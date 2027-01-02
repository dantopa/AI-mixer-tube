/**
 * What the app needs from "where the music comes from", and nothing else. The sources layer (`src/sources`) implements it;
 * the booth and the interface only know this file, so adding a source never touches them.
 */

/** A song as the app shows it, wherever it can be had from. */
export interface Tune {
  /** Its recording in the catalogue. Never changes, whatever source it ends up playing from. */
  id: string
  title: string
  /** What tells it apart from other versions of the same song: "en vivo", "remix de Fulano". */
  version?: string
  /** Everyone who signs it, as it is written on a cover. */
  artist: string
  album?: string
  seconds?: number
  /** Address of its cover, ready for an <img>. */
  cover?: string
  /** Whom to credit wherever it is shown, or a mix with it is saved. */
  credit?: Credit
  /** Where it can be had from, in the order they would be tried. Empty: it is in the catalogue and nobody has it. */
  offers: Offer[]
}

export interface Credit {
  text: string
  url?: string
  licence?: string
}

export interface Offer {
  source: string
  /** Name of the source, to be shown. */
  name: string
  /** Can be played at all, right now. */
  available: boolean
  /** Can go on a deck. */
  mixable: boolean
  /** Why not, in the person's words, when either is false. */
  why?: string
  /** The person chose this source for the song, its album or its artist. */
  chosenFor?: Scope
}

/** What a choice of source is about. */
export type Scope = 'recording' | 'album' | 'artist'

/** A place music comes from, as the interface shows it. */
export interface Source {
  id: string
  name: string
  /** One line about what it gives, for somebody who has never heard of it. */
  blurb: string
  state: 'ready' | 'disconnected' | 'expired' | 'needs-setup' | 'failed'
  /** What is missing or what went wrong, in the person's words. */
  detail?: string
  account?: string
  /** It is a program of this device and it is turned off: the address that starts it. To be opened with a tap. */
  wake?: string
  enabled: boolean
  /** Its songs are on this very device. */
  here: boolean
  /** Has to be connected (a tap, maybe a window of theirs) before it gives anything. */
  connects: boolean
  searches: boolean
  /** Takes links too, in the search box: a song, an album, a list. */
  links: boolean
  /** Knows songs that go with another one. */
  similar: boolean
  picks: boolean
  scans: boolean
  mixes: boolean
  /** A scan under way or left half done. */
  scan?: { found: number; total?: number; running: boolean }
  /** Added by the person: it can be removed. */
  plugin: boolean
  /** Where a plugin was added from. */
  address?: string
}

/** Somebody pasted an address, and not the name of a song. */
export const isLink = (text: string): boolean => /https?:\/\/\S/i.test(text)

export interface Finding {
  tunes: Tune[]
  /** What was found is one thing with a name, in its own order: an album, somebody's list. */
  list?: string
  /** Names of the sources that have not answered yet. */
  waiting: string[]
  /** Sources that could not answer, and why. */
  failed: { source: string; name: string; why: string }[]
}

declare const sealed: unique symbol

/**
 * The whole encoded song, allowed on a deck. Only the sources layer can make one, after checking the permission to mix:
 * the booth takes nothing else, and hands it back to `unseal` right before decoding.
 */
export interface DeckAudio {
  readonly [sealed]: true
  /** Names these exact bytes. Another file of the same recording may start elsewhere, so what was heard in it is kept under this name. */
  readonly audio: string
  readonly source: string
  /** Said out loud when it is not coming from where the person would expect: "Sonando desde Drive: Audius no respondió". */
  readonly notice?: string
}

export interface DeckRequest {
  /** Exactly the bytes that were heard before. Fails when they cannot be had any more; ask again without it, and listen again. */
  audio?: string
  /** Songs that may sound at the same time: the one before and the one after. */
  neighbours: string[]
  signal: AbortSignal
  onProgress?: (share: number) => void
}

/** Why a song cannot go on a deck, or cannot be played. The message is for the person. */
export class CannotPlay extends Error {
  /** It could still be listened to on its own. */
  readonly listenable: boolean

  constructor(message: string, listenable: boolean, options?: ErrorOptions) {
    super(message, options)
    this.name = 'CannotPlay'
    this.listenable = listenable
  }
}

export interface Library {
  /** Every source there is, the person's own order first to last. */
  sources(): Source[]
  /** Tells when anything a getter returns has changed. */
  onChange(listener: () => void): () => void

  tune(id: string): Tune | undefined
  /** Files dropped on the page, or chosen in the system's dialog. Those that are not music are left out and named. */
  addFiles(files: File[]): Promise<{ tunes: Tune[]; refused: { name: string; why: string }[] }>
  /** The source's own chooser. Call it from a tap. */
  pick(source: string): Promise<Tune[]>
  /**
   * Asks every source at once; [onFinding] is called with everything found so far each time one answers. A link is only
   * shown to the sources that open links.
   */
  search(text: string, signal: AbortSignal, onFinding: (f: Finding) => void): Promise<void>
  /**
   * Songs to play after [tune], the closest first, from the first source that knows of any. None of [except] is among
   * them, nor another version of one. Empty when nobody knows; throws, in the person's words, when nobody could answer.
   */
  similar(tune: string, except: string[], signal: AbortSignal): Promise<Tune[]>
  /** Everything known, for a search box that is still empty: newest first. */
  recent(limit: number): Tune[]

  /** Call it from a tap: it may open a window of the source. */
  connect(source: string): Promise<void>
  disconnect(source: string): Promise<void>
  setEnabled(source: string, on: boolean): void
  setOrder(sources: string[]): void
  scan(source: string, on: boolean): void
  /** From now on this song, its album or its artist comes from [source] first; null goes back to the general order. */
  choose(tune: string, scope: Scope, source: string | null): void

  /** The song for a deck, whole. Throws a `CannotPlay` when no source may give it. */
  openForDeck(tune: string, request: DeckRequest): Promise<DeckAudio>
  /** The bytes inside, once: they move to the decoder. */
  unseal(audio: DeckAudio): ArrayBuffer
  /** An address an <audio> element can play, for listening to one song on its own. */
  openToListen(tune: string, signal: AbortSignal): Promise<{ url: string; notice?: string; release: () => void }>
  /** What the app itself heard in a song: it wins over what its source says. */
  heard(tune: string, measured: { bpm: number; key?: { tonic: number; minor: boolean } }): void

  /** Songs that may be another one already in the catalogue: nobody but the person can tell. */
  doubts(): Doubt[]
  /** "It is that one." Nothing automatic ever changes it again. */
  same(doubt: Pick<Doubt, 'source' | 'track'>, tune: string): void
  /** "It is none of them": it becomes a song of its own. */
  different(doubt: Pick<Doubt, 'source' | 'track'>): Tune
  /** These are in the set: remembered even if they are never opened. */
  keep(tunes: string[]): void
  /** Out of the catalogue for good, with the copy of its file if the app keeps one. */
  forget(tune: string): Promise<void>
  /** What the last `pick` left out, and why. */
  refusals(): { name: string; why: string }[]
  /** Bytes of songs kept on this device, and a way to let go of them. */
  kept(): number
  letGo(): Promise<void>
  /** Something the person did could not be saved; undefined while all is well. */
  trouble(): string | undefined

  /** Plugins: reads the manifest at [address] so that the person can decide, and installs it once they have. */
  inspectPlugin(address: string): Promise<PluginOffer>
  installPlugin(offer: PluginOffer, granted: { mix: boolean; settings: Record<string, string> }): Promise<void>
  removePlugin(source: string): Promise<void>
}

export interface Doubt {
  source: string
  track: string
  tune: Tune
  /** What it could be, the most likely first. */
  maybe: Tune[]
}

/** What a plugin asks for, to be read by a person before saying yes. */
export interface PluginOffer {
  address: string
  id: string
  name: string
  version: string
  /** Addresses it would be able to talk to. */
  hosts: string[]
  wantsToMix: boolean
  can: string[]
  /** What it needs to be told: the address of your server, a user name. Secret ones are shown as a password box. */
  settings: { key: string; label: string; secret: boolean; required: boolean; placeholder?: string }[]
}
