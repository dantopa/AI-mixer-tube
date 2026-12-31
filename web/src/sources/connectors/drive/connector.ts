import {
  CONTRACT_VERSION,
  type Capabilities,
  type ConnectionStatus,
  type Handover,
  type Playable,
  type PlayableRequest,
  type SourceConnector,
  type SourceTrack,
} from '../../contract.ts'
import { SourceError } from '../../errors.ts'
import { browserCanPlay, titleFrom, type CanPlay } from '../../media/formats.ts'
import type { Reading } from '../../media/read.ts'
import { download } from '../../net/download.ts'
import { pool } from '../../net/pool.ts'
import { cross, type Cross, type Crossing, type GoogleKeys } from './bridge.ts'
import type { PickedFile } from './line.ts'

const FILES = 'https://www.googleapis.com/drive/v3/files'

/** The permission is taken for gone a little before Google does, so that no download starts with one that is about to end. */
const MARGIN_MS = 60_000

export interface DriveOptions {
  keys: GoogleKeys | null
  canPlay?: CanPlay
  keepCover?: (picture: Blob) => Promise<string | undefined>
  /** Replaced in tests. */
  cross?: Cross
  fetch?: typeof fetch
  now?: () => number
  read?: (url: string, headers: Record<string, string>, name: string, canPlay: CanPlay) => Promise<Reading>
}

/**
 * The person's Google Drive, seen through a keyhole: only the files they choose in Google's own dialog (`drive.file`). It
 * cannot list the rest, and does not want to.
 *
 * The permission lives in this object and nowhere else: not in storage, not in a log, not in an address, not in anything
 * handed to the app. When it runs out, only a tap renews it.
 */
export class Drive implements SourceConnector {
  readonly id = 'drive'
  readonly name = 'Google Drive'
  readonly blurb = 'Los temas de tu Drive que vos elijas. El resto, ni lo vemos.'
  readonly apiVersion = CONTRACT_VERSION
  readonly connects = true
  readonly capabilities: Capabilities = { search: false, libraryScan: false, pick: true, canMix: true, mixWith: 'any', keep: 'forever' }

  private readonly keys: GoogleKeys | null
  private readonly cross: Cross
  private readonly fetch: typeof fetch
  private readonly now: () => number
  private readonly canPlay: CanPlay
  private readonly keepCover: (picture: Blob) => Promise<string | undefined>
  private readonly read: NonNullable<DriveOptions['read']>
  /** Hidden even from whoever prints or serialises this object. */
  #permission: { token: string; until: number } | null = null
  /** It had one, and it ran out: there is something to renew. */
  private had = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly listeners = new Set<(s: ConnectionStatus) => void>()

  constructor(o: DriveOptions) {
    this.keys = o.keys
    this.cross = o.cross ?? cross
    this.fetch = o.fetch ?? globalThis.fetch.bind(globalThis)
    this.now = o.now ?? Date.now
    this.canPlay = o.canPlay ?? browserCanPlay
    this.keepCover = o.keepCover ?? (async () => undefined)
    this.read = o.read ?? readAtDistance
  }

  status(): ConnectionStatus {
    if (!this.keys) return { state: 'needs-setup', missing: 'Falta la clave de Google que solo puede crear quien publica la app.' }
    if (this.#permission && this.now() < this.#permission.until) return { state: 'ready', expiresAt: this.#permission.until }
    return { state: this.had ? 'expired' : 'disconnected' }
  }

  async connect(signal?: AbortSignal): Promise<ConnectionStatus> {
    if (this.keys) this.accept(await this.cross('token', this.keys, signal))
    return this.status()
  }

  async disconnect(): Promise<void> {
    const token = this.#permission?.token
    this.#permission = null
    this.had = false
    this.tell()
    // In the body, not in the address. It answers nothing that matters, and if it fails the permission dies within the hour.
    if (token)
      await this.fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token }) }).catch(() => {})
  }

  onStatus(listener: (s: ConnectionStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async pick(signal?: AbortSignal): Promise<Handover> {
    if (!this.keys) throw new SourceError('unauthorised', 'there is no Google key')
    const crossing = await this.cross('songs', this.keys, signal)
    this.accept(crossing)
    const refused: Handover['refused'] = []
    const tracks = await pool(crossing?.files ?? [], 4, async (file): Promise<SourceTrack | null> => {
      const id = idOf(file)
      const bare: SourceTrack = {
        id,
        title: titleFrom(file.name),
        artists: [],
        sizeBytes: file.sizeBytes,
        mimeType: file.mimeType,
        playable: true,
      }
      // The tags are at the ends of the file: a few small requests instead of all of it. If that fails, the name will do.
      const reading = await this.read(address(id), this.headers(id), file.name, this.canPlay).catch(() => null)
      if (!reading) return bare
      if ('why' in reading) {
        refused.push({ name: file.name, why: reading.why })
        return null
      }
      const { track, picture } = reading.song
      return { ...bare, ...track, artworkUrl: picture && (await this.keepCover(picture).catch(() => undefined)) }
    })
    return { tracks: tracks.filter((t) => t !== null), refused }
  }

  async getPlayable(id: string, { signal, onProgress }: PlayableRequest): Promise<Playable> {
    try {
      const blob = await download(address(id), { headers: this.headers(id), signal, onProgress, fetch: this.fetch })
      if (!blob.type.startsWith('video/')) return { kind: 'blob', blob, mimeType: blob.type || 'audio/mpeg' }
      const { audioOf } = await import('../../media/read.ts')
      return { kind: 'blob', blob: await audioOf(blob), mimeType: 'audio/mp4' }
    } catch (e) {
      // Google no longer takes it, whatever the clock says (the person may have taken it back from their account).
      if (e instanceof SourceError && e.message.endsWith('401')) this.expire()
      throw e
    }
  }

  private headers(id: string): Record<string, string> {
    if (!this.#permission || this.now() >= this.#permission.until) throw new SourceError('unauthorised', 'the permission ran out')
    const [file, key] = id.split('~')
    return { Authorization: `Bearer ${this.#permission.token}`, ...(key && { 'X-Goog-Drive-Resource-Keys': `${file}/${key}` }) }
  }

  private accept(crossing: Crossing | null): void {
    if (!crossing) return
    const lasts = crossing.expiresInSec * 1000 - MARGIN_MS
    this.#permission = { token: crossing.token, until: this.now() + lasts }
    this.had = true
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.expire(), lasts)
    this.tell()
  }

  private expire(): void {
    this.#permission = null
    this.tell()
  }

  private tell(): void {
    for (const l of this.listeners) l(this.status())
  }
}

const idOf = (f: PickedFile) => (f.resourceKey ? `${f.id}~${f.resourceKey}` : f.id)
const address = (id: string) => `${FILES}/${encodeURIComponent(id.split('~')[0])}?alt=media&supportsAllDrives=true`

async function readAtDistance(url: string, headers: Record<string, string>, name: string, canPlay: CanPlay): Promise<Reading> {
  const [{ readFrom }, { UrlSource }] = await Promise.all([import('../../media/read.ts'), import('mediabunny')])
  const source = new UrlSource(url, {
    requestInit: { headers },
    getRetryDelay: (attempts) => (attempts < 2 ? 1 : null),
    handleUnhandledError: () => {},
  })
  return readFrom(
    source,
    name,
    canPlay,
    async () => new Uint8Array(await (await fetch(url, { headers: { ...headers, Range: 'bytes=0-15' } })).arrayBuffer()),
  )
}
