import type { OfficialRecording } from './api.ts'

/** What can be asked about a recording. */
export type Question = { by: 'isrc'; isrc: string } | { by: 'mbid'; mbid: string } | { by: 'names'; title: string; artist: string }

const MOST_FOUND = 10
const MOST_WORDS = 12

/** The question in MusicBrainz's words: a path and its parameters, from the address of its API. */
export function addressOf(q: Question): string {
  if (q.by === 'mbid')
    return `recording/${q.mbid}?${new URLSearchParams({ inc: 'artist-credits isrcs releases release-groups', fmt: 'json' })}`
  // An ISRC could be looked up too, but only the search tells the albums in the same answer.
  const query =
    q.by === 'isrc'
      ? `isrc:${q.isrc}`
      : [clause('recording', q.title, 'AND'), clause('artist', q.artist, 'OR')].filter(Boolean).join(' AND ')
  return `recording?${new URLSearchParams({ query, limit: String(MOST_FOUND), fmt: 'json' })}`
}

/**
 * All the words of a title, any of the artists': sources disagree on whom to credit. Lower case and only letters and
 * digits, so that nothing in a name can be taken for an operator; a name made of signs ("÷") goes as it is, in quotes.
 */
function clause(field: string, text: string, joint: 'AND' | 'OR'): string {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].slice(0, MOST_WORDS)
  if (words.length) return `${field}:(${words.join(` ${joint} `)})`
  return text.trim() ? `${field}:"${text.trim().replace(/["\\]/g, '\\$&')}"` : ''
}

/** Reads a search or a lookup: the two say almost the same in slightly different ways. */
export function readRecordings(body: unknown): OfficialRecording[] {
  const root = body as Row | null
  const rows = Array.isArray(root?.recordings) ? (root.recordings as Row[]) : typeof root?.id === 'string' ? [root] : null
  if (!rows) throw new Error('that is not an answer from MusicBrainz')
  return rows.map(readRecording)
}

type Row = Record<string, unknown>
const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : [])
const text = (v: unknown): string => (typeof v === 'string' ? v : '')

function readRecording(r: Row): OfficialRecording {
  const disambiguation = text(r.disambiguation)
  const album = bestAlbum(rows(r.releases))
  return {
    mbid: text(r.id),
    title: text(r.title),
    ...(disambiguation && { disambiguation }),
    artists: rows(r['artist-credit']).map((c) => {
      const artist = (c.artist ?? {}) as Row
      return { mbid: text(artist.id), name: text(artist.name) }
    }),
    ...(typeof r.length === 'number' && { durationSec: r.length / 1000 }),
    isrcs: (Array.isArray(r.isrcs) ? r.isrcs : [])
      .map((i: unknown) => text(typeof i === 'object' ? (i as Row | null)?.id : i))
      .filter(Boolean),
    ...(album && { album }),
  }
}

/** Of everything it came out on: official before promotional, its own before compilations, albums before singles, the first before the rest. */
function bestAlbum(releases: Row[]): OfficialRecording['album'] {
  const ranked = releases.flatMap((release) => {
    const group = (release['release-group'] ?? {}) as Row
    const mbid = text(group.id)
    if (!mbid) return []
    const year = Number(/^\d{4}/.exec(text(release.date) || text(group['first-release-date']))?.[0]) || undefined
    const own = !(Array.isArray(group['secondary-types']) && group['secondary-types'].includes('Compilation'))
    const official = release.status === undefined || release.status === 'Official'
    const rank = (official ? 0 : 4) + (own ? 0 : 2) + (group['primary-type'] === 'Album' ? 0 : 1)
    return [
      {
        album: { mbid, title: text(group.title) || text(release.title), ...(year && { year }) },
        order: rank * 10_000 + (year ?? 9999),
      },
    ]
  })
  return ranked.sort((a, b) => a.order - b.order)[0]?.album
}
