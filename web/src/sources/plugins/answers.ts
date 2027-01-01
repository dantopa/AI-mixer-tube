import type { MusicalKey, Playable, ScanPage, SearchPage, SourceTrack } from '../contract.ts'
import { SourceError } from '../errors.ts'
import { allows } from './hosts.ts'
import { tidy } from './tidy.ts'

/**
 * Reads what a plugin answers. It is somebody else's code, so nothing is taken as it comes: every field is checked and
 * copied, sizes are capped, and an address the app would follow has to be one the plugin itself is allowed to talk to
 * (otherwise the app would be making for it the request that the cage forbids).
 *
 * A wrong optional field is dropped; a wrong song is left out of its page; anything worse is a broken plugin.
 */

const MOST_TRACKS = 1000
const LONGEST_ID = 1000
const LONGEST_TEXT = 500
const LONGEST_COVER = 400_000

export function readSearchPage(value: unknown, hosts: readonly string[]): SearchPage {
  const page = fields(value, 'a page of songs')
  const name = typeof page.list === 'object' && page.list !== null ? words((page.list as Record<string, unknown>).name) : undefined
  return { tracks: readTracks(page.tracks, hosts), ...cursor(page.next), ...(name && { list: { name } }) }
}

export function readScanPage(value: unknown, hosts: readonly string[]): ScanPage {
  const page = fields(value, 'a page of songs')
  const total = within(page.total, 0, 1e7)
  return { tracks: readTracks(page.tracks, hosts), ...cursor(page.next), ...(total !== undefined && { total }) }
}

/** The person's name in that source, when the plugin says it. */
export function readAccount(value: unknown): string | undefined {
  return typeof value === 'object' && value !== null ? words((value as Record<string, unknown>).account) : undefined
}

export function readPlayable(value: unknown, hosts: readonly string[]): Playable {
  const p = fields(value, 'something to play')
  if (p.kind === 'external-player') {
    const playerId = words(p.playerId)
    const ref = words(p.ref)
    if (!playerId || !ref) throw broken('an external player without a name or a song')
    return { kind: 'external-player', playerId, ref }
  }
  const mimeType =
    typeof p.mimeType === 'string' && /^(audio|video|application)\/[\w.+-]+(;[\w\s=".,+-]*)?$/.test(p.mimeType) ? p.mimeType : null
  if (!mimeType) throw broken('audio without a type')
  if (p.kind === 'blob') {
    // The cage sends the bytes: a Blob born inside it cannot be read out here in every browser.
    if (!(p.bytes instanceof ArrayBuffer) || p.bytes.byteLength === 0) throw broken('a song without bytes')
    return { kind: 'blob', blob: new Blob([p.bytes], { type: mimeType }), mimeType }
  }
  if (p.kind !== 'audio') throw broken('something that is neither an address nor bytes')
  if (typeof p.url !== 'string' || !allows(hosts, p.url)) throw broken('audio at an address nobody approved')
  const expiresAt = within(p.expiresAt, 0, Number.MAX_SAFE_INTEGER)
  const sizeBytes = within(p.sizeBytes, 1, 2 ** 40)
  return {
    kind: 'audio',
    url: p.url,
    mimeType,
    ...(expiresAt !== undefined && { expiresAt }),
    ...(sizeBytes !== undefined && { sizeBytes }),
  }
}

function readTracks(value: unknown, hosts: readonly string[]): SourceTrack[] {
  if (!Array.isArray(value)) throw broken('a page without songs')
  return value.slice(0, MOST_TRACKS).flatMap((v) => readTrack(v, hosts) ?? [])
}

/** One song, or null when it has no id or no title: there is nothing to show or to play. */
export function readTrack(value: unknown, hosts: readonly string[]): SourceTrack | null {
  if (typeof value !== 'object' || value === null) return null
  const t = value as Record<string, unknown>
  const title = words(t.title)
  if (typeof t.id !== 'string' || t.id === '' || t.id.length > LONGEST_ID || !title) return null
  const track: SourceTrack = {
    id: t.id,
    title,
    artists: Array.isArray(t.artists) ? t.artists.slice(0, 30).flatMap((a) => words(a) ?? []) : [],
    playable: t.playable !== false,
  }
  put(track, 'versionNote', words(t.versionNote))
  put(track, 'album', words(t.album))
  put(track, 'albumArtist', words(t.albumArtist))
  put(track, 'year', within(t.year, 1000, 3000))
  put(track, 'durationSec', within(t.durationSec, 0.1, 86_400))
  put(track, 'isrc', pattern(t.isrc, /^[a-z]{2}-?[a-z0-9]{3}-?\d{2}-?\d{5}$/i))
  put(track, 'mbid', pattern(t.mbid, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)?.toLowerCase())
  put(track, 'artworkUrl', cover(t.artworkUrl, hosts))
  put(track, 'bpm', within(t.bpm, 20, 400))
  put(track, 'key', key(t.key))
  put(track, 'sizeBytes', within(t.sizeBytes, 1, 2 ** 40))
  put(track, 'mimeType', words(t.mimeType))
  if (t.mixBlock === 'licence' || t.mixBlock === 'gated') track.mixBlock = t.mixBlock
  put(track, 'credit', credit(t.credit))
  return track
}

const broken = (what: string) => new SourceError('broken', `the plugin answered ${what}`)

function fields(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw broken(`something that is not ${what}`)
  return v as Record<string, unknown>
}

function put<K extends keyof SourceTrack>(track: SourceTrack, field: K, value: SourceTrack[K] | undefined): void {
  if (value !== undefined) track[field] = value
}

function words(v: unknown): string | undefined {
  return typeof v === 'string' ? tidy(v).slice(0, LONGEST_TEXT) || undefined : undefined
}

const pattern = (v: unknown, shape: RegExp): string | undefined => (typeof v === 'string' && shape.test(v) ? v : undefined)

const within = (v: unknown, least: number, most: number): number | undefined =>
  typeof v === 'number' && v >= least && v <= most ? v : undefined

function cursor(v: unknown): { next?: string } {
  if (v === undefined || v === null || v === '') return {}
  if (typeof v !== 'string' || v.length > LONGEST_ID) throw broken('a page whose continuation is not text')
  return { next: v }
}

/** On an approved host, or a small picture written in the address itself (servers that ask for a password in a header). */
function cover(v: unknown, hosts: readonly string[]): string | undefined {
  if (typeof v !== 'string') return undefined
  if (/^data:image\/(png|jpeg|webp|gif|avif);base64,/.test(v)) return v.length <= LONGEST_COVER ? v : undefined
  return allows(hosts, v) ? v : undefined
}

function key(v: unknown): MusicalKey | undefined {
  if (typeof v !== 'object' || v === null) return undefined
  const { tonic, mode } = v as Record<string, unknown>
  if (!Number.isInteger(tonic) || (tonic as number) < 0 || (tonic as number) > 11 || (mode !== 'major' && mode !== 'minor'))
    return undefined
  return { tonic: tonic as number, mode }
}

/** The link is for a person to tap, so any site will do, but only a site. */
function credit(v: unknown): SourceTrack['credit'] {
  if (typeof v !== 'object' || v === null) return undefined
  const c = v as Record<string, unknown>
  const text = words(c.text)
  if (!text) return undefined
  const url = pattern(c.url, /^https?:\/\/[^\s]{1,1000}$/)
  const licence = words(c.licence)
  return { text, ...(url && { url }), ...(licence && { licence }) }
}
