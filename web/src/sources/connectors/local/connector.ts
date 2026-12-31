import {
  CONTRACT_VERSION,
  type Capabilities,
  type ConnectionStatus,
  type Handover,
  type Playable,
  type SourceConnector,
  type SourceTrack,
} from '../../contract.ts'
import { SourceError } from '../../errors.ts'
import { browserCanPlay, type CanPlay } from '../../media/formats.ts'
import { pool } from '../../net/pool.ts'
import type { Shelf } from '../../storage/shelf.ts'
import type { Store } from '../../storage/store.ts'

/** What is remembered of a file between visits. */
interface FileRecord {
  id: string
  name: string
  mimeType: string
  /** Only its audio is ever used, or copied. */
  video: boolean
  /** Where it is, in the browsers that let a page remember it. In the others there is a copy in the app. */
  handle?: FileSystemFileHandle
}

type Remembered = FileSystemFileHandle & {
  queryPermission?(o: { mode: 'read' }): Promise<PermissionState>
  requestPermission?(o: { mode: 'read' }): Promise<PermissionState>
}

export interface LocalFilesOptions {
  store: Store
  /** For the copies; null where the browser has no private files. */
  copies: Shelf | null
  canPlay?: CanPlay
  /** Keeps a cover found inside a file, and returns the address it will have. */
  keepCover?: (picture: Blob) => Promise<string | undefined>
}

const TYPES = {
  'audio/*': ['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.aif', '.aiff'],
  'video/mp4': ['.mp4', '.m4v', '.mov', '.webm'],
} as const

/** Files read at the same time: enough to keep the disk busy without filling a phone's memory. */
const WIDTH = 4

const MB = 2 ** 20

/**
 * The person's own files. Chromium lets a page remember where a file is; the others forget it when the page closes, so
 * there the app keeps a copy. Nothing ever leaves the device.
 */
export class LocalFiles implements SourceConnector {
  readonly id = 'local'
  readonly name = 'Este aparato'
  readonly blurb = 'Los temas que ya tenés acá. No salen a ningún lado.'
  readonly apiVersion = CONTRACT_VERSION
  readonly here = true
  readonly capabilities: Capabilities = { search: false, libraryScan: false, pick: true, canMix: true, mixWith: 'any', keep: 'forever' }

  private readonly store: Store
  private readonly copies: Shelf | null
  private readonly canPlay: CanPlay
  private readonly keepCover: (picture: Blob) => Promise<string | undefined>
  private readonly records = new Map<string, FileRecord>()
  /** Files handed over during this visit: these can be read whatever happens. */
  private readonly open = new Map<string, File>()
  private readonly granted = new Set<string>()
  private readonly asleep = new Set<string>()
  private sizes = new Map<string, number>()
  /** Songs that did not fit: they last as long as the page. */
  private readonly homeless = new Set<string>()
  private toCopy = 0
  private copying: Promise<void> = Promise.resolve()
  private readonly listeners = new Set<(s: ConnectionStatus) => void>()

  private constructor(o: LocalFilesOptions) {
    this.store = o.store
    this.copies = o.copies
    this.canPlay = o.canPlay ?? browserCanPlay
    this.keepCover = o.keepCover ?? (async () => undefined)
  }

  static async open(options: LocalFilesOptions): Promise<LocalFiles> {
    const c = new LocalFiles(options)
    for (const [id, record] of await options.store.all<FileRecord>('files')) c.records.set(id, record)
    c.sizes = (await options.copies?.list().catch(() => null)) ?? new Map()
    await c.checkPermissions()
    return c
  }

  status(): ConnectionStatus {
    if (this.asleep.size > 0) return { state: 'expired' }
    const notes: string[] = []
    // Closing the page now would lose them.
    if (this.toCopy > 0) notes.push(`Copiando ${this.toCopy === 1 ? 'un tema' : `${this.toCopy} temas`} adentro de la app…`)
    if (this.used >= MB) notes.push(`Copias adentro de la app: ${roomWords(this.used)}.`)
    if (this.homeless.size > 0)
      notes.push(
        `${this.homeless.size === 1 ? 'Un tema no entró y dura' : `${this.homeless.size} temas no entraron y duran`} hasta que cierres la página.`,
      )
    return { state: 'ready', ...(notes.length > 0 && { note: notes.join(' ') }) }
  }

  /** Bytes of the copies in the app. */
  get used(): number {
    return [...this.sizes.values()].reduce((n, s) => n + s, 0)
  }

  /** Asks the browser again for the files of other days. One prompt covers them all, so after a yes the rest are only checked. */
  async connect(): Promise<ConnectionStatus> {
    for (const id of [...this.asleep]) {
      if (!this.asleep.has(id)) continue
      const handle = this.records.get(id)!.handle as Remembered
      const answer = await handle.requestPermission?.({ mode: 'read' }).catch(() => 'prompt')
      if (answer !== 'granted') break
      await this.checkPermissions()
    }
    return this.tell()
  }

  async disconnect(): Promise<void> {}

  onStatus(listener: (s: ConnectionStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  holds(id: string): boolean {
    return this.open.has(id) || this.granted.has(id) || this.sizes.has(id)
  }

  async pick(): Promise<Handover> {
    const picker = (globalThis as { showOpenFilePicker?: (o: object) => Promise<FileSystemFileHandle[]> }).showOpenFilePicker
    if (!picker) return this.take(await chooseFiles())
    let handles: FileSystemFileHandle[]
    try {
      handles = await picker({ id: 'temas', startIn: 'music', multiple: true, types: [{ description: 'Música', accept: TYPES }] })
    } catch (e) {
      // Inside somebody else's page it is there but not allowed. The tap still counts for the dialog of always.
      if (e instanceof DOMException && e.name === 'SecurityError') return this.take(await chooseFiles())
      throw e
    }
    return this.adopt(await pool(handles, WIDTH, async (handle) => ({ file: await handle.getFile(), handle })))
  }

  take(files: File[]): Promise<Handover> {
    return this.adopt(files.map((file) => ({ file })))
  }

  async getPlayable(id: string): Promise<Playable> {
    const record = this.records.get(id)
    if (!record) throw new SourceError('unavailable', 'no such file')
    try {
      const { file, whole } = await this.find(record)
      if (!record.video || !whole) return { kind: 'blob', blob: file, mimeType: record.mimeType, atHand: true }
      const { audioOf } = await import('../../media/read.ts')
      return { kind: 'blob', blob: await audioOf(file), mimeType: record.mimeType }
    } catch (e) {
      if (e instanceof SourceError) throw e
      const denied = e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError')
      // Moved, renamed, deleted, or changed since it was handed over: to this app it is all the same.
      this.granted.delete(id)
      this.open.delete(id)
      throw new SourceError(denied ? 'unauthorised' : 'unavailable', e instanceof Error ? e.name : String(e), { cause: e })
    }
  }

  /** The person does not want it here any more. */
  async forget(id: string): Promise<void> {
    this.records.delete(id)
    this.open.delete(id)
    this.granted.delete(id)
    this.asleep.delete(id)
    this.homeless.delete(id)
    this.store.remove('files', id)
    if (this.sizes.delete(id)) await this.copies?.remove(id).catch(() => {})
    this.tell()
  }

  /** Resolves when the copies under way are done. */
  settled(): Promise<void> {
    return this.copying
  }

  // ---------------------------------------------------------------------------------------------------------------------

  private async find(record: FileRecord): Promise<{ file: Blob; whole: boolean }> {
    const open = this.open.get(record.id)
    if (open) return { file: open, whole: true }
    if (record.handle && this.granted.has(record.id)) return { file: await record.handle.getFile(), whole: true }
    // The copy of a video is already only its audio.
    const copy = this.sizes.has(record.id) ? await this.copies?.read(record.id) : undefined
    if (copy) return { file: copy, whole: false }
    throw new SourceError(
      record.handle ? 'unauthorised' : 'unavailable',
      record.handle ? 'the browser wants to ask again' : 'the page was closed since',
    )
  }

  private async adopt(all: { file: File; handle?: FileSystemFileHandle }[]): Promise<Handover> {
    if (all.length === 0) return { tracks: [], refused: [] }
    const { read } = await import('../../media/read.ts')
    const refused: Handover['refused'] = []
    const tracks = await pool(all, WIDTH, async ({ file, handle }): Promise<SourceTrack | null> => {
      const reading = await read(file, file.name, this.canPlay)
      if ('why' in reading) {
        refused.push({ name: file.name, why: reading.why })
        return null
      }
      const { track, mimeType, video, picture } = reading.song
      const id = await fingerprint(file)
      const record: FileRecord = { id, name: file.name, mimeType, video, ...(handle && { handle }) }
      this.open.set(id, file)
      this.asleep.delete(id)
      if (handle) this.granted.add(id)
      this.remember(record)
      if (!handle && !this.sizes.has(id)) this.copy(record, file)
      return {
        ...track,
        id,
        artworkUrl: picture && (await this.keepCover(picture).catch(() => undefined)),
        sizeBytes: file.size,
        mimeType,
        playable: true,
      }
    })
    this.tell()
    return { tracks: tracks.filter((t) => t !== null), refused }
  }

  private remember(record: FileRecord): void {
    this.records.set(record.id, record)
    this.store.put('files', record.id, record)
  }

  /** One at a time and in the background: the song can already be played from the file itself. */
  private copy(record: FileRecord, file: File): void {
    this.toCopy++
    this.copying = this.copying.then(async () => {
      try {
        if (!this.copies) throw new Error('no private files here')
        // Asked once there is something worth protecting: without it the browser may delete the copies to make room.
        if (this.sizes.size === 0) await navigator.storage?.persist?.()
        const content = record.video ? await (await import('../../media/read.ts')).audioOf(file) : file
        await this.copies.write(record.id, content)
        this.sizes.set(record.id, content.size)
        this.homeless.delete(record.id)
      } catch {
        this.homeless.add(record.id)
      }
      this.toCopy--
      this.tell()
    })
  }

  private async checkPermissions(): Promise<void> {
    await pool([...this.records.values()], 16, async ({ id, handle }) => {
      if (!handle || this.open.has(id)) return
      const state = await (handle as Remembered).queryPermission?.({ mode: 'read' }).catch(() => 'denied')
      if (state === 'granted' || state === undefined) {
        this.granted.add(id)
        this.asleep.delete(id)
      } else if (!this.sizes.has(id)) this.asleep.add(id)
    })
  }

  private tell(): ConnectionStatus {
    const status = this.status()
    for (const l of this.listeners) l(status)
    return status
  }
}

/** The same file has the same id after being renamed or moved. Its ends are enough to tell it from any other, and quick to read. */
async function fingerprint(file: Blob): Promise<string> {
  const END = 65_536
  const ends = new Blob([String(file.size), file.slice(0, END), file.slice(Math.max(END, file.size - END))])
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await ends.arrayBuffer()))
  return `f_${[...digest.subarray(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

/** The system's file dialog, for browsers without file handles. Closing it without choosing gives nothing, not an error. */
function chooseFiles(): Promise<File[]> {
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.accept = Object.entries(TYPES)
    .flatMap(([type, extensions]) => [type, ...extensions])
    .join(',')
  input.hidden = true
  // Safari forgets a dialog whose input is not in the page.
  document.body.append(input)
  return new Promise<File[]>((resolve) => {
    input.onchange = () => resolve([...(input.files ?? [])])
    input.oncancel = () => resolve([])
    input.click()
  }).finally(() => input.remove())
}

const roomWords = (bytes: number) =>
  bytes < 1000 * MB ? `${Math.round(bytes / MB)} MB` : `${(bytes / (1024 * MB)).toFixed(1).replace('.', ',')} GB`
