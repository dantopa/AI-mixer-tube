import type { FromScribe, ToScribe } from './scribe.worker.ts'

/** A folder of whole files on this device, by name. */
export interface Shelf {
  /** Sizes by name, the oldest first. */
  list(): Promise<Map<string, number>>
  read(name: string): Promise<Blob | undefined>
  /** Rejects when it does not fit, leaving nothing behind. */
  write(name: string, content: Blob): Promise<void>
  remove(name: string): Promise<void>
}

export class MemoryShelf implements Shelf {
  private readonly files = new Map<string, Blob>()

  async list(): Promise<Map<string, number>> {
    return new Map([...this.files].map(([name, blob]) => [name, blob.size]))
  }
  async read(name: string): Promise<Blob | undefined> {
    return this.files.get(name)
  }
  async write(name: string, content: Blob): Promise<void> {
    this.files.set(name, content)
  }
  async remove(name: string): Promise<void> {
    this.files.delete(name)
  }
}

/**
 * A folder in the origin private file system: real files, that the browser reads from disk as they are played. Every file
 * carries its size in its name, so one that was cut short (the tab died while writing it) gives itself away.
 */
export class PrivateShelf implements Shelf {
  private readonly folder: string

  constructor(folder: string) {
    this.folder = folder
  }

  async list(): Promise<Map<string, number>> {
    const found: { name: string; size: number; at: number }[] = []
    const directory = await this.directory()
    for await (const [stored, handle] of entries(directory)) {
      if (handle.kind !== 'file') continue
      const file = await (handle as FileSystemFileHandle).getFile()
      const { name, size } = unlabelled(stored)
      if (size === file.size) found.push({ name, size, at: file.lastModified })
      else await directory.removeEntry(stored).catch(() => {})
    }
    return new Map(found.sort((a, b) => a.at - b.at).map((f) => [f.name, f.size]))
  }

  async read(name: string): Promise<Blob | undefined> {
    for await (const [stored, handle] of entries(await this.directory())) {
      if (unlabelled(stored).name === name) return (handle as FileSystemFileHandle).getFile()
    }
    return undefined
  }

  write(name: string, content: Blob): Promise<void> {
    return scribe({ folder: this.folder, name: `${name}.${content.size}`, content })
  }

  async remove(name: string): Promise<void> {
    const directory = await this.directory()
    for await (const [stored] of entries(directory))
      if (unlabelled(stored).name === name) await directory.removeEntry(stored).catch(() => {})
  }

  private async directory(): Promise<FileSystemDirectoryHandle> {
    return (await navigator.storage.getDirectory()).getDirectoryHandle(this.folder, { create: true })
  }
}

/** Whether this browser, in this window, has a private file system at all: private windows often do not. */
export async function hasPrivateFiles(): Promise<boolean> {
  try {
    await navigator.storage.getDirectory()
    return true
  } catch {
    return false
  }
}

const entries = (d: FileSystemDirectoryHandle) =>
  (d as unknown as { entries(): AsyncIterableIterator<[string, FileSystemHandle]> }).entries()

function unlabelled(stored: string): { name: string; size: number } {
  const cut = stored.lastIndexOf('.')
  return { name: stored.slice(0, cut), size: Number(stored.slice(cut + 1)) }
}

let worker: Worker | null = null
let last = 0
const waiting = new Map<number, { resolve: () => void; reject: (e: Error) => void }>()

/** One file at a time, off the page's thread. */
function scribe(job: Omit<ToScribe, 'job'>): Promise<void> {
  if (!worker) {
    worker = new Worker(new URL('./scribe.worker.ts', import.meta.url), { type: 'module', name: 'scribe' })
    worker.onmessage = ({ data }: MessageEvent<FromScribe>) => {
      const who = waiting.get(data.job)
      waiting.delete(data.job)
      if (data.failure) who?.reject(new DOMException(data.failure.message, data.failure.name))
      else who?.resolve()
    }
  }
  return new Promise((resolve, reject) => {
    waiting.set(++last, { resolve, reject })
    worker!.postMessage({ ...job, job: last } satisfies ToScribe)
  })
}
