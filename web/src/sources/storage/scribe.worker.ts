/**
 * Writes files into the origin private file system. It has to be a worker: writing there from the page came to Safari
 * years after this did.
 */
export interface ToScribe {
  job: number
  folder: string
  name: string
  content: Blob
}

export interface FromScribe {
  job: number
  failure?: { name: string; message: string }
}

/** Only known to the types of workers, which this project does not load. */
interface SyncAccessHandle {
  truncate(size: number): void
  write(data: Uint8Array, options: { at: number }): number
  flush(): void
  close(): void
}

const page = self as unknown as { postMessage(m: FromScribe): void; onmessage: ((e: MessageEvent<ToScribe>) => void) | null }

let queue: Promise<void> = Promise.resolve()

page.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      await write(data)
      page.postMessage({ job: data.job })
    } catch (e) {
      const { name, message } = e instanceof Error ? e : { name: 'UnknownError', message: String(e) }
      page.postMessage({ job: data.job, failure: { name, message } })
    }
  })
}

async function write({ folder, name, content }: ToScribe): Promise<void> {
  const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder, { create: true })
  const file = (await directory.getFileHandle(name, { create: true })) as FileSystemFileHandle & {
    createSyncAccessHandle(): Promise<SyncAccessHandle>
  }
  const out = await file.createSyncAccessHandle()
  let whole = false
  try {
    out.truncate(0)
    let at = 0
    const reader = content.stream().getReader()
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      const written = out.write(part.value, { at })
      if (written < part.value.length) throw new DOMException('There is no room left', 'QuotaExceededError')
      at += written
    }
    out.flush()
    whole = true
  } finally {
    out.close()
    if (!whole) await directory.removeEntry(name).catch(() => {})
  }
}
