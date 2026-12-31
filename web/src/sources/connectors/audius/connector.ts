import {
  CONTRACT_VERSION,
  type Capabilities,
  type ConnectionStatus,
  type Playable,
  type SearchPage,
  type SourceConnector,
  type SourceTrack,
  type TrackQuery,
} from '../../contract.ts'
import { httpError, SourceError } from '../../errors.ts'
import { parseKey } from '../../mapping/keys.ts'

const API = 'https://api.audius.co/v1'
const SITE = 'https://audius.co'
const PAGE = 25
/** It serves everything as MP3 at 320 kbps, and does not say how long an answer is going to be. */
const BYTES_PER_SECOND = 40_000
/**
 * Their own host in front of all the nodes, where the API sends whoever asks for a song. Covers are asked of it too: the
 * node that each one is said to be on was down for one in ten when measured, and this answered every time.
 */
const NODES = 'https://creatornode.audius.co'

/** What this uses of a track, of all that the API sends (https://api.audius.co/v1, July 2025 terms). */
export interface AudiusTrack {
  id: string
  title: string
  user: { name: string }
  collaborators?: { name: string }[] | null
  duration: number
  permalink?: string | null
  genre?: string | null
  license?: string | null
  isrc?: string | null
  bpm?: number | null
  musical_key?: string | null
  release_date?: string | null
  artwork?: Record<string, unknown> | null
  album_backlink?: { playlist_name?: string } | null
  remix_of?: { tracks?: unknown[] } | null
  cover_original_song_title?: string | null
  is_streamable?: boolean
  is_available?: boolean
  is_delete?: boolean
  is_stream_gated?: boolean
  allowed_api_keys?: string[] | null
  access?: { stream?: boolean }
}

export interface AudiusOptions {
  /** Whether its songs may be mixed. See `setup.ts`: it takes more than technically being able to. */
  mix: boolean
  fetch?: typeof fetch
}

/**
 * Audius: an open catalogue where artists publish by themselves. Search and streaming need no account.
 *
 * Its terms let an app keep songs for the session and no longer, ask for credit, and do not say whether a mix is among the
 * uses that a "music player" is licensed for; until they do, mixing is behind a switch.
 */
export class Audius implements SourceConnector {
  readonly id = 'audius'
  readonly name = 'Audius'
  readonly blurb = 'Música que los artistas publican por su cuenta. Gratis y sin cuenta.'
  readonly apiVersion = CONTRACT_VERSION
  readonly capabilities: Capabilities
  private readonly fetch: typeof fetch

  constructor({ mix, fetch = globalThis.fetch.bind(globalThis) }: AudiusOptions) {
    this.capabilities = { search: true, libraryScan: false, pick: false, canMix: mix, mixWith: 'any', keep: 'session' }
    this.fetch = fetch
  }

  status(): ConnectionStatus {
    return { state: 'ready' }
  }

  async connect(): Promise<ConnectionStatus> {
    return this.status()
  }

  async disconnect(): Promise<void> {}

  async search({ text, limit = PAGE, cursor }: TrackQuery, signal?: AbortSignal): Promise<SearchPage> {
    const offset = Number(cursor ?? 0)
    const query = new URLSearchParams({ query: text, limit: String(limit), offset: String(offset) })
    const response = await this.fetch(`${API}/tracks/search?${query}`, { signal })
    const failure = httpError(response, 'the search')
    if (failure) throw failure
    const { data } = (await response.json()) as { data?: AudiusTrack[] }
    if (!Array.isArray(data)) throw new SourceError('broken', 'the search answered something else')
    return { tracks: data.filter((t) => !t.is_delete).map(describe), ...(data.length === limit && { next: String(offset + limit) }) }
  }

  async getPlayable(id: string): Promise<Playable> {
    // It redirects to whichever node has the song, with a signature of its own that is made on the spot: it never gets old here.
    return { kind: 'audio', url: `${API}/tracks/${encodeURIComponent(id)}/stream`, mimeType: 'audio/mpeg' }
  }
}

function describe(t: AudiusTrack): SourceTrack {
  const locked = t.is_stream_gated === true && t.access?.stream !== true
  const licence = t.license?.trim() || undefined
  const artwork = t.artwork?.['480x480'] ?? t.artwork?.['150x150']
  const note = [t.remix_of?.tracks?.length ? 'remix' : '', t.cover_original_song_title ? 'cover' : ''].filter(Boolean).join(' ')
  return {
    id: t.id,
    title: t.title,
    artists: [t.user.name, ...(t.collaborators ?? []).map((c) => c.name)],
    ...(note && { versionNote: note }),
    ...(t.album_backlink?.playlist_name && { album: t.album_backlink.playlist_name }),
    ...(t.release_date && { year: new Date(t.release_date).getUTCFullYear() }),
    durationSec: t.duration,
    sizeBytes: t.duration * BYTES_PER_SECOND,
    ...(t.isrc && { isrc: t.isrc }),
    ...(typeof artwork === 'string' && { artworkUrl: NODES + new URL(artwork).pathname }),
    ...(t.bpm && { bpm: t.bpm }),
    ...(t.musical_key && { key: parseKey(t.musical_key) }),
    mimeType: 'audio/mpeg',
    playable: !locked && t.is_streamable !== false && t.is_available !== false && !t.allowed_api_keys?.length,
    ...(locked ? { mixBlock: 'gated' } : forbidsMixing(licence) ? { mixBlock: 'licence' } : {}),
    credit: {
      text: `${t.title}, de ${t.user.name}, en Audius`,
      ...(t.permalink && { url: SITE + t.permalink }),
      ...(licence && { licence }),
    },
  }
}

/**
 * A mix is a derivative work. Whoever wrote "All rights reserved" or chose a licence without derivatives has already
 * answered. With no licence written, the Open Music License of the network applies, and that is what the switch is about.
 */
export function forbidsMixing(licence: string | undefined): boolean {
  if (!licence) return false
  if (/all rights reserved/i.test(licence)) return true
  return /no[- ]?deriv|\bND\b/i.test(licence)
}
