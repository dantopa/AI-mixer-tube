import type { MusicalKey, SourceId, SourceTrack } from '../contract.ts'
import type { Version } from '../mapping/versions.ts'

/**
 * The catalogue: what exists, whether or not anybody can play it.
 *
 * Ids are the app's own. A MusicBrainz id is a fact ABOUT an entity, not its name: half of what people play here (their
 * own files, somebody's edit on Audius) will never be in MusicBrainz. Where an entity's names come from is written down,
 * because only the central data of MusicBrainz (CC0) is used, and because names typed in a file may be replaced by
 * official ones while names the user corrected may not.
 */
export type ArtistId = `art_${string}`
export type AlbumId = `alb_${string}`
export type RecordingId = `rec_${string}`

export type Origin = 'musicbrainz' | 'source' | 'user'

export interface Artist {
  id: ArtistId
  name: string
  mbid?: string
  origin: Origin
}

export interface Album {
  id: AlbumId
  title: string
  artistIds: ArtistId[]
  year?: number
  /** MusicBrainz release GROUP: the album, not one of its pressings. */
  mbid?: string
  artworkUrl?: string
  origin: Origin
}

/** One performance as it was fixed: a remix, a live take or an extended cut is another recording. */
export interface Recording {
  id: RecordingId
  /** The song's name without its version. */
  title: string
  version: Version
  artistIds: ArtistId[]
  albumIds: AlbumId[]
  durationSec?: number
  isrcs: string[]
  mbid?: string
  artworkUrl?: string
  origin: Origin
  addedAt: number
  /** When its official names were last looked for. */
  askedAt?: number
  /** The user said it was that other one all along. What still asks for this id gets the other. */
  mergedInto?: RecordingId
}

export type MatchMethod =
  /** Identifiers written in the file or given by the source. */
  | 'isrc'
  | 'mbid'
  /** What it sounds like (Chromaprint + AcoustID). */
  | 'fingerprint'
  /** Artist, title, version and length. */
  | 'names'
  /** The user said so. Nothing automatic ever changes it. */
  | 'manual'
  /** Nothing in the catalogue was it: the entity was created from the song itself. */
  | 'created'

export interface Suggestion {
  recordingId: RecordingId
  method: MatchMethod
  confidence: number
}

/** A song of a source, tied to the recording it is. */
export interface Link {
  sourceId: SourceId
  track: SourceTrack
  recordingId: RecordingId
  method: MatchMethod
  /** 0..1. */
  confidence: number
  /** False = "sin confirmar": it may be one of [suggestions], and the user has to say. */
  confirmed: boolean
  suggestions: Suggestion[]
  /** Seen in the last complete scan of its source. */
  present: boolean
  seenAt: number
  /** Names the exact bytes it gave the last time it was opened. */
  audio?: string
}

export type LinkKey = `${SourceId}\u0000${string}`
export const linkKey = (sourceId: SourceId, trackId: string): LinkKey => `${sourceId}\u0000${trackId}`

/**
 * Tempo or key of a recording, and who says it. MusicBrainz has neither, and sources are wrong often (Audius gives a
 * cumbia at 75 bpm as 150), so every opinion is kept with its origin instead of overwriting one field.
 */
export type Measure =
  | { kind: 'bpm'; value: number; origin: 'analysis' | 'source'; sourceId?: SourceId; confidence: number; at: number }
  | { kind: 'key'; value: MusicalKey; origin: 'analysis' | 'source'; sourceId?: SourceId; confidence: number; at: number }

/** How far a scan got, so that it goes on from there after closing the app. */
export interface ScanState {
  sourceId: SourceId
  /** The person wants it running: it picks itself up when it can. */
  wanted: boolean
  cursor?: string
  found: number
  total?: number
  /** When this pass over the library began: what has not been seen since is gone from the source. */
  startedAt: number
  finishedAt?: number
}
