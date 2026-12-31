import type { SourceTrack } from '../contract.ts'
import type { MatchMethod, RecordingId, Suggestion } from '../catalogue/model.ts'
import { artistWords, plain, similarity, wordsAgree } from './names.ts'
import { parseTitle, sameVersion, splitNames, type ParsedTitle, type Version } from './versions.ts'

/** From here on a song is tied to a recording without asking. Below it, down to [DOUBT], it is offered to the user. */
export const CONFIRM = 0.85
export const DOUBT = 0.6

/** What matching needs to know about a recording of the catalogue. */
export interface KnownRecording {
  id: RecordingId
  title: string
  version: Version
  artists: string[]
  durationSec?: number
  isrcs: string[]
  mbid?: string
}

/** What the fingerprint service answered: MusicBrainz recordings that sound like it, 0..1. */
export interface Heard {
  mbid: string
  score: number
}

export type MatchDecision =
  | { kind: 'same'; recordingId: RecordingId; method: MatchMethod; confidence: number }
  /** Something is close, not close enough. Never assigned silently. */
  | { kind: 'doubt'; suggestions: Suggestion[] }
  | { kind: 'new' }

interface Reading extends ParsedTitle {
  artists: string[]
}

/** Names as they are compared. Worked out once: a library is thousands of songs against thousands of recordings. */
interface Plain {
  title: string
  artists: Set<string>
}

const plainNames = new WeakMap<KnownRecording, Plain>()

function plainOf(k: KnownRecording): Plain {
  let p = plainNames.get(k)
  if (!p) plainNames.set(k, (p = { title: plain(k.title), artists: artistWords(k.artists) }))
  return p
}

/**
 * The ways a song's names can be read. Uploads and untagged files say "Artist - Song" in the title and carry the
 * uploader (or nobody) as the artist, so that reading competes with the literal one.
 */
export function readings(track: Pick<SourceTrack, 'title' | 'artists' | 'versionNote'>): Reading[] {
  const literal = parseTitle(track.title, track.versionNote)
  const out: Reading[] = [{ ...literal, artists: [...track.artists, ...literal.guests] }]
  const cut = /^(.+?)\s+[-–—]\s+(.+)$/.exec(literal.song)
  if (cut) out.push({ ...literal, song: cut[2], artists: [...splitNames(cut[1]), ...literal.guests] })
  return out
}

/**
 * Which recording of the catalogue a source's song is.
 *
 * Identifiers first, then what it sounds like, then names; the first method that is sure wins. All of them answer to two
 * vetoes, because each one lies in its own way (an ISRC copied from the album to the remix, a fingerprint that only heard
 * the two minutes a radio edit shares with the long cut): the version named in the title and the length must agree.
 */
export function matchTrack(track: SourceTrack, known: Iterable<KnownRecording>, heard: readonly Heard[] = []): MatchDecision {
  const ways = readings(track)
  const said = ways.map((way): Plain => ({ title: plain(way.song), artists: artistWords(way.artists) }))
  const best = new Map<RecordingId, Suggestion>()
  const offer = (recordingId: RecordingId, method: MatchMethod, confidence: number) => {
    const before = best.get(recordingId)
    if (!before || confidence > before.confidence) best.set(recordingId, { recordingId, method, confidence })
  }
  const isrc = track.isrc && normaliseIsrc(track.isrc)

  for (const k of known) {
    const version = sameVersion(ways[0].version, k.version)
    // Identifiers point here but the title says it is another version: one of the two is wrong, and only a person can tell.
    const vetoed = (confidence: number) => {
      if (version === 'no') return Math.min(confidence, 0.65)
      return Math.min(confidence, lengthCeiling(track.durationSec, k.durationSec))
    }
    if (track.mbid && track.mbid === k.mbid) offer(k.id, 'mbid', vetoed(0.99))
    if (isrc && k.isrcs.includes(isrc)) offer(k.id, 'isrc', vetoed(0.97))
    for (const h of heard) if (h.mbid === k.mbid) offer(k.id, 'fingerprint', vetoed(0.95 * h.score))

    if (version === 'no') continue
    for (const way of said) {
      const names = namesConfidence(way, plainOf(k))
      if (names === 0) continue
      const total = Math.min(names, lengthConfidence(track.durationSec, k.durationSec))
      offer(k.id, 'names', version === 'unsure' ? Math.min(total, 0.75) : total)
    }
  }

  const ranked = [...best.values()].filter((s) => s.confidence >= DOUBT).sort((a, b) => b.confidence - a.confidence)
  if (ranked.length === 0) return { kind: 'new' }
  const [first, second] = ranked
  // Two recordings that fit equally well (the album has the song twice) are a question, not a coin toss.
  const tied = second !== undefined && first.confidence - second.confidence < 0.02 && first.method === 'names'
  if (first.confidence >= CONFIRM && !tied)
    return { kind: 'same', recordingId: first.recordingId, method: first.method, confidence: first.confidence }
  return { kind: 'doubt', suggestions: ranked.slice(0, 5) }
}

/** 0..0.95 from artist and title alone, before looking at the length. */
function namesConfidence(a: Plain, b: Plain): number {
  // The cheap question first: nearly every pair is of two different artists.
  const artist = wordsAgree(a.artists, b.artists)
  if (artist < 0.5) return 0
  const title = similarity(a.title, b.title)
  if (title < 0.85) return 0
  return 0.95 - (title < 1 ? 0.12 : 0) - (artist < 1 ? 0.2 * (1 - artist) + 0.05 : 0)
}

/** How sure names can be, given how far apart the two lengths are. An unlabelled extended cut shows up only here. */
function lengthConfidence(a?: number, b?: number): number {
  if (!a || !b) return 0.7
  const gap = Math.abs(a - b)
  if (gap <= 2.5) return 0.95
  if (gap <= 5) return 0.87
  if (gap <= 10) return 0.72
  return 0
}

/** The most an identifier is worth, given the lengths: past ten seconds apart it is pointing at another cut. */
function lengthCeiling(a?: number, b?: number): number {
  if (!a || !b) return 1
  return Math.abs(a - b) <= 10 ? 1 : 0.7
}

/** "US-UM7-17-03861" and "usum71703861" are the same code. */
export const normaliseIsrc = (code: string): string => code.replace(/[^a-z0-9]/gi, '').toUpperCase()
