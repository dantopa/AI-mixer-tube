/**
 * The contract between the app and every place music comes from.
 *
 * The app, the catalogue and the audio engine only know what is in this file. A connector (local files, Google Drive,
 * Audius, a plugin somebody wrote for their own server) translates its source into these types and nothing else leaves it:
 * no tokens, no source-specific errors, no "if it is Audius" anywhere outside the Audius connector.
 */

/**
 * Version of this contract. A connector written for another major version is refused.
 * 1.1: a source may open links, know songs like another one, and say that what it found is a list.
 */
export const CONTRACT_VERSION = '1.1'

export type SourceId = string

export interface Capabilities {
  /** `search` exists: the source can be asked for songs by text. */
  search: boolean
  /** `scan` exists: the source can list everything the user has in it, page by page. */
  libraryScan: boolean
  /** `search` also takes an address of the source (a song, an album, somebody's list) and answers with what is there. */
  links?: boolean
  /** `similar` exists: given a song, its own or anybody's, it knows others that go with it. */
  similar?: boolean
  /** `pick` exists: the user chooses songs in a dialog of the source itself (Google's file chooser, the system's). */
  pick: boolean
  /**
   * The connector ASKS to be mixed: its terms allow it and the app can read the whole encoded song. Asking is not
   * getting: the app grants it (see `mixPolicy.ts`), so a plugin cannot give itself the permission.
   */
  canMix: boolean
  /** What may sound at the same time as a song of this source. */
  mixWith: 'any' | 'same-source'
  /** How long the bytes of a song may be kept. Audius allows the session and no more; the user's own files, for good. */
  keep: 'nothing' | 'session' | 'forever'
}

/** Every text in here is for the person, in their language. */
export type ConnectionStatus =
  /** [note]: something worth knowing although all is well, such as how much room its copies take. */
  | { state: 'ready'; account?: string; expiresAt?: number; note?: string }
  | { state: 'disconnected' }
  /** The permission ran out and only a tap of the user can renew it. */
  | { state: 'expired' }
  /** Built, but it needs a credential that only the owner of the app can create. */
  | { state: 'needs-setup'; missing: string }
  | { state: 'failed'; reason: string }

export interface TrackQuery {
  text: string
  /** At most this many songs per page. */
  limit?: number
  /** `next` of the page before. */
  cursor?: string
}

export interface MusicalKey {
  /** 0 = C ... 11 = B. */
  tonic: number
  mode: 'major' | 'minor'
}

/** Why one song cannot be mixed although its source can. */
export type MixBlock = 'licence' | 'gated'

/** A song as its source describes it. Nothing here has been checked against the catalogue yet. */
export interface SourceTrack {
  /** The song's id inside the source. Stable: the same song keeps it between scans. */
  id: string
  title: string
  artists: string[]
  /** What the source knows about which version it is and the title may not say: "remix", "live at Luna Park". */
  versionNote?: string
  album?: string
  albumArtist?: string
  year?: number
  durationSec?: number
  isrc?: string
  /** MusicBrainz id of the RECORDING, when the tags carry it. */
  mbid?: string
  artworkUrl?: string
  /** What the source says about tempo and key. The app's own analysis is kept apart and wins. */
  bpm?: number
  key?: MusicalKey
  sizeBytes?: number
  mimeType?: string
  /** False when the song exists but cannot be played now: deleted, paid, blocked for this user. */
  playable: boolean
  mixBlock?: MixBlock
  /** Whom to credit, and how, wherever the song is shown or a mix with it is exported. */
  credit?: { text: string; url?: string; licence?: string }
}

export interface SearchPage {
  tracks: SourceTrack[]
  next?: string
  /** They are one thing, in this order: an album, somebody's list. Only when a link was asked for. */
  list?: { name: string }
}

/** The song others have to go with. */
export interface Seed {
  /** Given when the song is the source's own. */
  id?: string
  title: string
  artists: string[]
  durationSec?: number
}

export interface ScanPage {
  tracks: SourceTrack[]
  /** Where to go on. Absent on the last page. Must stay valid across restarts: that is what makes a scan resumable. */
  next?: string
  /** Songs in the whole library, when the source knows. */
  total?: number
}

export type Playable =
  /** The app reads the bytes itself: the address must allow it (CORS) and need no secret header. */
  | { kind: 'audio'; url: string; mimeType: string; expiresAt?: number; sizeBytes?: number }
  /**
   * The connector already has the bytes, or had to fetch them itself because that takes its token. [atHand]: asking again
   * costs nothing (a file on this device), so there is no point in keeping a copy.
   */
  | { kind: 'blob'; blob: Blob; mimeType: string; atHand?: boolean }
  /** Sounds inside somebody else's player. There are no bytes, so it can never enter a deck. */
  | { kind: 'external-player'; playerId: string; ref: string }

export interface PlayableRequest {
  /** 'deck' needs the whole song to analyse and mix it; 'listen' may start with the first bytes. */
  purpose: 'deck' | 'listen'
  signal?: AbortSignal
  onProgress?: (received: number, total?: number) => void
}

/** Files somebody handed over, and the ones that could not be taken: [why] is for the person. */
export interface Handover {
  tracks: SourceTrack[]
  refused: { name: string; why: string }[]
}

export interface SourceConnector {
  readonly id: SourceId
  readonly name: string
  /** One line about what it gives, for somebody who has never heard of it. */
  readonly blurb?: string
  readonly apiVersion: string
  readonly capabilities: Capabilities
  /** It gives nothing until the user connects it. */
  readonly connects?: boolean
  /** Its songs are on this very device. */
  readonly here?: boolean
  status(): ConnectionStatus
  /** May open a window of the source, so the app calls it from a tap. */
  connect(signal?: AbortSignal): Promise<ConnectionStatus>
  disconnect(): Promise<void>
  search?(query: TrackQuery, signal?: AbortSignal): Promise<SearchPage>
  scan?(cursor?: string, signal?: AbortSignal): Promise<ScanPage>
  /** Songs to play after that one, the closest first. */
  similar?(seed: Seed, signal?: AbortSignal): Promise<SearchPage>
  pick?(signal?: AbortSignal): Promise<Handover>
  /** Takes files dropped on the page, or chosen in the system's dialog. */
  take?(files: File[]): Promise<Handover>
  /** This song can be played right now, whatever `status` says: its file is open, or there is a copy on this device. */
  holds?(sourceTrackId: string): boolean
  /** The person took this song out of the catalogue: whatever is kept of it can go. */
  forget?(sourceTrackId: string): Promise<void>
  /** Every failure is a `SourceError`, except the caller's own cancellation (an `AbortError`). */
  getPlayable(sourceTrackId: string, request: PlayableRequest): Promise<Playable>
  /** The source is a program of this very device, and the last time nobody answered: the address that starts it. */
  wake?(): string | undefined
  /** Tells when the status changes on its own: a permission that ran out, a plugin that died, a program that was turned off. */
  onStatus?(listener: (status: ConnectionStatus) => void): () => void
}

/** A connector is accepted when its major version is ours and its minor is not newer than ours. */
export function speaksOurContract(apiVersion: string): boolean {
  const parse = (v: string) => /^(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number)
  const theirs = parse(apiVersion)
  const ours = parse(CONTRACT_VERSION)
  return theirs !== undefined && ours !== undefined && theirs[0] === ours[0] && theirs[1] <= ours[1]
}
