import { openLibrary, type LibraryOptions } from '../../src/sources/index.ts'
import {
  CONTRACT_VERSION,
  type Capabilities,
  type ConnectionStatus,
  type Playable,
  type PlayableRequest,
  type ScanPage,
  type SearchPage,
  type Seed,
  type SourceConnector,
  type SourceTrack,
  type TrackQuery,
} from '../../src/sources/contract.ts'
import { SourceError } from '../../src/sources/errors.ts'
import { plain } from '../../src/sources/mapping/names.ts'
import { MemoryShelf } from '../../src/sources/storage/shelf.ts'
import { MemoryStore } from '../../src/sources/storage/store.ts'

export interface FakeOptions {
  name?: string
  capabilities?: Partial<Capabilities>
  songs?: SourceTrack[]
  /** What the library is read in. */
  pageSize?: number
}

/** A source that does what it is told, including failing. */
export class Fake implements SourceConnector {
  readonly id: string
  readonly name: string
  readonly apiVersion = CONTRACT_VERSION
  readonly capabilities: Capabilities
  songs: SourceTrack[]
  pageSize: number
  state: ConnectionStatus = { state: 'ready' }
  /** Thrown instead of giving a song, this many times (Infinity: always). */
  trouble: { error: unknown; times: number } = { error: null, times: 0 }
  /** Gives this instead of the bytes of the song. */
  gives: ((id: string, r: PlayableRequest) => Playable | Promise<Playable>) | null = null
  searching: ((q: TrackQuery, signal?: AbortSignal) => Promise<SearchPage>) | null = null
  /** With `similar: true` among its capabilities. */
  goesWith: ((seed: Seed, signal?: AbortSignal) => Promise<SearchPage>) | null = null
  scanning: ((cursor?: string, signal?: AbortSignal) => Promise<ScanPage>) | null = null
  /** Songs it has been asked for, in order. */
  readonly asked: string[] = []
  private readonly listeners = new Set<(s: ConnectionStatus) => void>()

  constructor(id: string, { name = id.toUpperCase(), capabilities = {}, songs = [], pageSize = 2 }: FakeOptions = {}) {
    this.id = id
    this.name = name
    this.songs = songs
    this.pageSize = pageSize
    this.capabilities = { search: true, libraryScan: true, pick: true, canMix: true, mixWith: 'any', keep: 'nothing', ...capabilities }
  }

  status(): ConnectionStatus {
    return this.state
  }
  become(state: ConnectionStatus): void {
    this.state = state
    for (const l of this.listeners) l(state)
  }
  onStatus(l: (s: ConnectionStatus) => void): () => void {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }
  async connect(): Promise<ConnectionStatus> {
    this.become({ state: 'ready' })
    return this.state
  }
  async disconnect(): Promise<void> {
    this.become({ state: 'disconnected' })
  }
  async pick(): Promise<{ tracks: SourceTrack[]; refused: [] }> {
    return { tracks: this.songs, refused: [] }
  }
  async search(q: TrackQuery, signal?: AbortSignal): Promise<SearchPage> {
    if (this.searching) return this.searching(q, signal)
    return { tracks: this.songs.filter((s) => plain(s.title).includes(plain(q.text))) }
  }
  async similar(seed: Seed, signal?: AbortSignal): Promise<SearchPage> {
    return this.goesWith ? this.goesWith(seed, signal) : { tracks: [] }
  }
  async scan(cursor?: string, signal?: AbortSignal): Promise<ScanPage> {
    if (this.scanning) return this.scanning(cursor, signal)
    const from = Number(cursor ?? 0)
    const to = from + this.pageSize
    return { tracks: this.songs.slice(from, to), total: this.songs.length, ...(to < this.songs.length && { next: String(to) }) }
  }
  async getPlayable(id: string, r: PlayableRequest): Promise<Playable> {
    this.asked.push(id)
    if (this.trouble.times > 0) {
      this.trouble.times--
      throw this.trouble.error
    }
    if (this.gives) return this.gives(id, r)
    if (!this.songs.some((s) => s.id === id)) throw new SourceError('unavailable', 'no such song')
    return { kind: 'blob', blob: new Blob([bytesOf(this.id, id)]), mimeType: 'audio/mpeg' }
  }

  fails(error: unknown, times = Infinity): void {
    this.trouble = { error, times }
  }
}

/** Every song of every source has bytes of its own. */
export const bytesOf = (source: string, id: string) => new TextEncoder().encode(`${source}/${id}`)

let last = 0
export const song = (title: string, artist = 'Los Palmeras', over: Partial<SourceTrack> = {}): SourceTrack => ({
  id: `t${++last}`,
  title,
  artists: artist ? [artist] : [],
  durationSec: 200,
  playable: true,
  ...over,
})

/** The whole layer over fake sources, with its storage in memory; [again] opens it as another day would. */
export async function world(connectors: SourceConnector[], options: LibraryOptions & { store?: MemoryStore } = {}) {
  const store = options.store ?? new MemoryStore()
  const shelves = new Map<string, MemoryShelf>()
  const shelf = (folder: string) => shelves.get(folder) ?? shelves.set(folder, new MemoryShelf()).get(folder)!
  const open = () => openLibrary({ shelf, ...options, store, connectors: async () => connectors })
  const library = await open()
  return {
    library,
    store,
    shelf,
    again: async () => {
      await library.settled()
      return open()
    },
  }
}

export const now = () => ({ neighbours: [] as string[], signal: new AbortController().signal })
export const text = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes)
/** Lets everything that is already waiting happen. */
export const settle = (ms = 5) => new Promise((r) => setTimeout(r, ms))
