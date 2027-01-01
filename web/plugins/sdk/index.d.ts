/**
 * All a plugin needs to know, in one file without dependencies. Your plugin is plain JavaScript; this is only so that your
 * editor helps you:
 *
 *     /** @type {import('../sdk').Plugin} *\/
 *     export default {
 *       async search({ text }, { settings, signal }) { ... },
 *       async getPlayable(id, { settings, signal }) { ... },
 *     }
 */

/** The default export of `plugin.js`. */
export interface Plugin {
  /** Optional. Tells whether the settings work: called when the person connects the source. */
  connect?(context: Context): Promise<{ account?: string } | undefined>
  /** Needs `"search": true` in the manifest. With `"links": true`, the text may be an address the person pasted. */
  search?(query: Query, context: Context): Promise<SearchPage>
  /** Songs to play after that one, the closest first. Needs `"similar": true`. */
  similar?(seed: Seed, context: Context): Promise<SearchPage>
  /** Everything there is, page by page. Needs `"libraryScan": true`. [cursor] is the `next` of the page before. */
  scan?(cursor: string | undefined, context: Context): Promise<ScanPage>
  /** The audio of a song, given its id. */
  getPlayable(id: string, context: Context & { purpose: Purpose }): Promise<Playable>
}

/** 'deck': it will be analysed and mixed, whole. 'listen': it will just be played. */
export type Purpose = 'deck' | 'listen'

/** What every function gets last. */
export interface Context {
  /** What the person typed, by the keys of your manifest. */
  readonly settings: Readonly<Record<string, string>>
  /** Pass it to every `fetch`: it fires when nobody needs the answer any more, or when time is running out. */
  readonly signal: AbortSignal
  /** Call it while downloading something long: it shows how far it is and buys time. */
  progress(received: number, total?: number): void
  /**
   * An error the app understands. Throw it: `throw fail('unauthorised', 'wrong password')`. [detail] is for the log. The app
   * has its own words for each code; give [words] when you can say something more useful, such as what to do about it. They
   * go after your name ("Mi NAS: está apagado, prendelo"), so no capital and no period.
   */
  fail(code: ErrorCode, detail: string, more?: { words?: string; retryAfterMs?: number }): Error
}

export type ErrorCode =
  /** The server does not accept who we say we are. */
  | 'unauthorised'
  /** The source does not have that song, or not any more. */
  | 'unavailable'
  /** Too many requests. */
  | 'rate-limited'
  /** Nobody answers. A `fetch` that fails says this by itself. */
  | 'offline'
  | 'unsupported-format'
  | 'timeout'
  /** The server fell over, or what it answers makes no sense. */
  | 'broken'

export interface Query {
  text: string
  /** At most this many songs. */
  limit?: number
  /** The `next` of the page before. */
  cursor?: string
}

export interface SearchPage {
  tracks: Track[]
  /** Give it when there is more. */
  next?: string
  /** For a link to an album or to somebody's list: what it is called. The songs go in its order. */
  list?: { name: string }
}

/** The song others have to go with: one of yours, or anybody's. */
export interface Seed {
  /** Only when it is one of yours. */
  id?: string
  title: string
  artists: string[]
  durationSec?: number
}

export interface ScanPage {
  tracks: Track[]
  /** Give it when there is more. It has to work days later too: that is how an interrupted scan goes on. */
  next?: string
  /** Songs in all, if you know. */
  total?: number
}

export interface Track {
  /** Your own id for the song. Always the same one. */
  id: string
  title: string
  artists: string[]
  /** Which version of the song it is, when you know and the title may not say: "remix", "en vivo en el Luna Park". */
  versionNote?: string
  album?: string
  albumArtist?: string
  year?: number
  durationSec?: number
  isrc?: string
  /** MusicBrainz id of the recording. */
  mbid?: string
  /** On one of your hosts, or `data:image/...;base64,` up to 300 kB. */
  artworkUrl?: string
  bpm?: number
  key?: { /** 0 = C ... 11 = B. */ tonic: number; mode: 'major' | 'minor' }
  sizeBytes?: number
  mimeType?: string
  /** False when it exists but cannot be played now. */
  playable: boolean
  /** Why this one may not be mixed, although your source may. */
  mixBlock?: 'licence' | 'gated'
  /** Whom to credit. */
  credit?: { text: string; url?: string; licence?: string }
}

export type Playable =
  /** The app downloads it: on one of your hosts, open to other sites (CORS), and with no special headers. */
  | { kind: 'audio'; url: string; mimeType: string; /** Milliseconds since 1970. */ expiresAt?: number; sizeBytes?: number }
  /** You already have the bytes, or only you can ask for them. */
  | { kind: 'blob'; blob: Blob; mimeType: string }
  | { kind: 'external-player'; playerId: string; ref: string }

/** `plugin.json`. */
export interface Manifest {
  /** Lower-case letters, digits and dashes. */
  id: string
  name: string
  version: string
  /** Version of this contract. The older one will do for a plugin without `links` and `similar`. */
  apiVersion: '1.0' | '1.1'
  /** One line about what it gives. */
  blurb?: string
  /** Your code, from where the manifest is: `plugin.js`. */
  code: string
  capabilities: {
    search?: boolean
    links?: boolean
    similar?: boolean
    libraryScan?: boolean
    /** Ask for it only if your source's terms allow mixing. The person decides. */
    canMix?: boolean
    /** 'same-source': its songs may only sound together with others of the same source. */
    mixWith?: 'any' | 'same-source'
    /** How long the app may keep the audio. 'session' unless you say otherwise. */
    keep?: 'nothing' | 'session' | 'forever'
  }
  /** Exact addresses you always need, with https. The person's own server is not one: make it a setting. */
  hosts?: string[]
  /** What the person has to tell you. */
  settings?: {
    key: string
    label: string
    required?: boolean
    /** A password: it is not shown while typed. */
    secret?: boolean
    /** The address of a server: once typed, you may talk to it. */
    address?: boolean
    placeholder?: string
  }[]
}
