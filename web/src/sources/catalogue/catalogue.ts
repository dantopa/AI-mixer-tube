import type { SourceId, SourceTrack } from '../contract.ts'
import { matchTrack, normaliseIsrc, readings, type Heard, type KnownRecording } from '../mapping/match.ts'
import { plain } from '../mapping/names.ts'
import { SCOPES, type Scope } from '../resolve/resolve.ts'
import type { Store } from '../storage/store.ts'
import {
  linkKey,
  type Album,
  type AlbumId,
  type Artist,
  type ArtistId,
  type Link,
  type LinkKey,
  type Measure,
  type Recording,
  type RecordingId,
} from './model.ts'

/** What a source says about tempo and key is worth this much: right often enough to show, never to mix by. */
const SOURCE_CONFIDENCE = 0.4

type EntityId = RecordingId | AlbumId | ArtistId

export interface OfficialNames extends Pick<Recording, 'title' | 'version' | 'isrcs' | 'durationSec'> {
  mbid: string
  artists: { name: string; mbid?: string }[]
  album?: { title: string; mbid?: string; year?: number; artworkUrl?: string }
}

/**
 * One list of recordings, whoever has them. Songs of every source are tied to it as they are seen; nothing in it depends
 * on a source being there, so a song nobody can play any more is still in its place.
 *
 * All of it lives in memory, where matching and searching are instant, and is written down behind the scenes. What only
 * showed up in a search stays in memory and is forgotten with the page: it is written the day somebody uses it.
 */
export class Catalogue {
  private readonly store: Store
  private readonly wall: () => number
  private last = 0
  private readonly artists = new Map<ArtistId, Artist>()
  private readonly albums = new Map<AlbumId, Album>()
  private readonly recordings = new Map<RecordingId, Recording>()
  private readonly links = new Map<LinkKey, Link>()
  private readonly measures = new Map<RecordingId, Measure[]>()
  private readonly choices = new Map<string, SourceId>()
  private readonly byRecording = new Map<RecordingId, Set<LinkKey>>()
  private readonly artistByName = new Map<string, ArtistId>()
  private readonly albumsByName = new Map<string, AlbumId[]>()
  private readonly index = new Index()
  /** What matching and searching read, made once per recording and thrown away when it changes. */
  private readonly known = new Map<RecordingId, KnownRecording>()
  private readonly words = new Map<RecordingId, string>()
  private readonly fleeting = new Set<RecordingId>()

  private constructor(store: Store, wall: () => number) {
    this.store = store
    this.wall = wall
  }

  static async open(store: Store, now: () => number = Date.now): Promise<Catalogue> {
    const c = new Catalogue(store, now)
    const [artists, albums, recordings, links, measures, choices] = await Promise.all([
      store.all<Artist>('artists'),
      store.all<Album>('albums'),
      store.all<Recording>('recordings'),
      store.all<Link>('links'),
      store.all<Measure[]>('measures'),
      store.all<SourceId>('choices'),
    ])
    for (const [, a] of artists) c.register(a)
    for (const [, a] of albums) c.shelve(a)
    for (const [, r] of recordings) c.recordings.set(r.id, r)
    for (const [, l] of links) {
      if (c.recordings.has(l.recordingId)) c.attach(l)
      c.last = Math.max(c.last, l.seenAt)
    }
    for (const [id, m] of measures) c.measures.set(id as RecordingId, m)
    for (const [k, s] of choices) c.choices.set(k, s)
    for (const r of c.recordings.values()) c.learn(r, true)
    return c
  }

  /** The time, never the same twice: what happened after a scan began has to be told from what happened before. */
  now(): number {
    return (this.last = Math.max(this.last + 1, this.wall()))
  }

  // ---- reading --------------------------------------------------------------------------------------------------------

  /** The recording known by [id], or the one it was merged into. */
  recording(id: string): Recording | undefined {
    let r = this.recordings.get(id as RecordingId)
    while (r?.mergedInto) r = this.recordings.get(r.mergedInto)
    return r
  }

  artist(id: ArtistId): Artist | undefined {
    return this.artists.get(id)
  }

  album(id: AlbumId): Album | undefined {
    return this.albums.get(id)
  }

  linksOf(id: RecordingId): Link[] {
    return [...(this.byRecording.get(id) ?? [])].map((k) => this.links.get(k)!)
  }

  link(sourceId: SourceId, trackId: string): Link | undefined {
    return this.links.get(linkKey(sourceId, trackId))
  }

  /** Songs that may be another one of the catalogue, and only a person can tell. */
  doubts(): Link[] {
    return [...this.links.values()].filter((l) => !l.confirmed && l.suggestions.length > 0 && !this.fleeting.has(l.recordingId))
  }

  measuresOf(id: RecordingId): readonly Measure[] {
    return this.measures.get(id) ?? []
  }

  /** The one to believe: ours if there is one, else the surest. */
  bestMeasure<K extends Measure['kind']>(id: RecordingId, kind: K): Extract<Measure, { kind: K }> | undefined {
    const worth = (m: Measure) => (m.origin === 'analysis' ? 1 : 0) + m.confidence
    const all = this.measuresOf(id).filter((m): m is Extract<Measure, { kind: K }> => m.kind === kind)
    return all.sort((a, b) => worth(b) - worth(a))[0]
  }

  /** Recordings whose names carry every word of [text], whole or begun. */
  find(text: string, limit: number): Recording[] {
    const words = plain(text).split(' ').filter(Boolean)
    const found: Recording[] = []
    if (words.length === 0) return found
    for (const r of this.recordings.values()) {
      if (r.mergedInto || this.fleeting.has(r.id)) continue
      const about = this.wordsOf(r)
      if (words.every((w) => about.includes(` ${w}`)) && found.push(r) === limit) break
    }
    return found
  }

  /** Newest first. */
  recent(limit: number): Recording[] {
    return [...this.recordings.values()]
      .filter((r) => !r.mergedInto && !this.fleeting.has(r.id))
      .sort((a, b) => b.addedAt - a.addedAt)
      .slice(0, limit)
  }

  names(r: Recording): string[] {
    return r.artistIds.flatMap((id) => this.artists.get(id)?.name ?? [])
  }

  // ---- songs coming in ------------------------------------------------------------------------------------------------

  /**
   * Ties a song of a source to its recording, or updates what is known about it. [fleeting]: it only showed up in a
   * search. [heard]: what a fingerprint service said about it.
   */
  add(
    sourceId: SourceId,
    track: SourceTrack,
    { fleeting = false, heard = [] }: { fleeting?: boolean; heard?: readonly Heard[] } = {},
  ): Link {
    const key = linkKey(sourceId, track.id)
    const before = this.links.get(key)
    const link = before ? this.refresh(before, track, heard) : this.place(sourceId, track, heard, fleeting)
    this.hearsay(link.recordingId, sourceId, track)
    if (!fleeting && this.fleeting.has(link.recordingId)) this.keep(link.recordingId)
    else this.saveLink(key, link)
    return link
  }

  private place(sourceId: SourceId, track: SourceTrack, heard: readonly Heard[], fleeting: boolean): Link {
    const decision = matchTrack(track, this.candidates(track, heard), heard)
    const same = decision.kind === 'same'
    const recordingId = same ? decision.recordingId : this.create(track, fleeting)
    const link: Link = {
      sourceId,
      track: { ...track },
      recordingId,
      method: same ? decision.method : 'created',
      confidence: same ? decision.confidence : 1,
      confirmed: decision.kind !== 'doubt',
      suggestions: decision.kind === 'doubt' ? decision.suggestions : [],
      present: true,
      seenAt: this.now(),
    }
    this.attach(link)
    this.complete(this.recordings.get(recordingId)!, track)
    return link
  }

  /**
   * The same song of the same source, seen again. Its data is replaced; the recording it was tied to by hand never is, and
   * the rest are thought again only when what identifies them has changed.
   */
  private refresh(link: Link, track: SourceTrack, heard: readonly Heard[]): Link {
    const r = this.recordings.get(link.recordingId)!
    const same = identity(link.track) === identity(track)
    Object.assign(link, { track: { ...track }, present: true, seenAt: this.now() })
    if (same || link.method === 'manual') {
      if (same) this.complete(r, track)
      return link
    }
    if (link.method === 'created' && this.byRecording.get(r.id)!.size === 1) {
      // The recording is nothing but this song: retagging the file corrects it, and whoever has its id still finds it.
      if (r.origin === 'source') this.describe(r, track)
      return link
    }
    const decision = matchTrack(track, this.candidates(track, heard), heard)
    if (decision.kind === 'same' && decision.recordingId === link.recordingId)
      return Object.assign(link, { method: decision.method, confidence: decision.confidence })
    this.detach(link)
    return Object.assign(this.place(link.sourceId, track, heard, this.fleeting.has(r.id)), { audio: link.audio })
  }

  /** Every song of [sourceId] not seen since [since] has left its source. It stays in the catalogue. */
  sweep(sourceId: SourceId, since: number): void {
    for (const [key, link] of this.links) {
      if (link.sourceId !== sourceId || link.seenAt >= since || !link.present) continue
      link.present = false
      this.saveLink(key, link)
    }
  }

  /** The source says it does not have this one any more. */
  lost(link: Link): void {
    link.present = false
    this.saveLink(linkKey(link.sourceId, link.track.id), link)
  }

  /** Remembers which bytes a song gave, to ask for the same ones another day. */
  opened(link: Link, audio: string): void {
    if (link.audio === audio) return
    link.audio = audio
    this.saveLink(linkKey(link.sourceId, link.track.id), link)
  }

  /** Somebody is using it: from now on it is written down, with everything that is known about it. */
  keep(id: RecordingId): void {
    const r = this.recordings.get(id)
    if (!r) return
    this.fleeting.delete(id)
    this.save('recordings', id, r)
    for (const a of r.artistIds) this.save('artists', a, this.artists.get(a))
    for (const a of r.albumIds) this.save('albums', a, this.albums.get(a))
    for (const k of this.byRecording.get(id) ?? []) this.save('links', k, this.links.get(k))
    const measures = this.measures.get(id)
    if (measures) this.save('measures', id, measures)
  }

  // ---- what the person says -------------------------------------------------------------------------------------------

  /** "These two are the same": it stays so whatever later scans think. */
  same(link: Link, target: RecordingId): void {
    const from = this.recordings.get(link.recordingId)
    this.detach(link)
    this.byHand(link, target)
    // An entity that existed only because of this song has no reason to go on, but somebody may still have its id.
    if (from && from.id !== target && from.origin === 'source' && !this.byRecording.get(from.id)?.size) {
      from.mergedInto = target
      this.index.forget(from.id)
      this.save('recordings', from.id, from)
      if (!this.measuresOf(target).some((m) => m.origin === 'analysis')) for (const m of this.measuresOf(from.id)) this.measure(target, m)
    }
  }

  /** "It is another one": it gets an entity of its own, or keeps the one it has when it is alone in it. */
  different(link: Link): void {
    const alone = this.byRecording.get(link.recordingId)?.size === 1
    this.detach(link)
    this.byHand(link, alone ? link.recordingId : this.create(link.track, false))
  }

  private byHand(link: Link, recordingId: RecordingId): void {
    Object.assign(link, { recordingId, method: 'manual', confidence: 1, confirmed: true, suggestions: [] } satisfies Partial<Link>)
    this.attach(link)
    this.keep(recordingId)
  }

  // ---- choices and measures -------------------------------------------------------------------------------------------

  /** Sources chosen for a recording, its album or its artist. With several albums or artists, the first that has a choice. */
  chosen(r: Recording): Partial<Record<Scope, SourceId>> {
    const out: Partial<Record<Scope, SourceId>> = {}
    for (const scope of SCOPES) {
      const id = about(r, scope).find((x) => this.choices.has(`${scope}/${x}`))
      if (id) out[scope] = this.choices.get(`${scope}/${id}`)
    }
    return out
  }

  choose(r: Recording, scope: Scope, sourceId: SourceId | null): void {
    const ids = about(r, scope)
    // Going back to the general order has to undo whichever of its artists (or albums) had been chosen for.
    for (const id of sourceId ? ids.slice(0, 1) : ids) {
      const key = `${scope}/${id}`
      if (sourceId) {
        this.choices.set(key, sourceId)
        this.save('choices', key, sourceId)
      } else {
        this.choices.delete(key)
        this.store.remove('choices', key)
      }
    }
    this.keep(r.id)
  }

  measure(id: RecordingId, m: Measure): void {
    const rest = this.measuresOf(id).filter((x) => x.kind !== m.kind || x.origin !== m.origin || x.sourceId !== m.sourceId)
    const all = [...rest, m]
    this.measures.set(id, all)
    if (!this.fleeting.has(id)) this.save('measures', id, all)
  }

  private hearsay(id: RecordingId, sourceId: SourceId, track: SourceTrack): void {
    const from = { origin: 'source', sourceId, confidence: SOURCE_CONFIDENCE, at: this.now() } as const
    if (track.bpm) this.measure(id, { kind: 'bpm', value: track.bpm, ...from })
    if (track.key) this.measure(id, { kind: 'key', value: track.key, ...from })
  }

  // ---- entities -------------------------------------------------------------------------------------------------------

  /** Official names and ids for a recording, from the metadata service. They give way to nothing but the person's own. */
  official(r: Recording, names: OfficialNames): void {
    if (r.origin === 'user') return
    r.mbid = names.mbid
    r.title = names.title
    r.version = names.version
    r.artistIds = names.artists.map((a) => this.artistNamed(a.name, 'musicbrainz', a.mbid))
    if (names.album)
      r.albumIds = [
        this.albumNamed(names.album.title, r.artistIds, 'musicbrainz', names.album),
        ...r.albumIds.filter((id) => plain(this.albums.get(id)?.title ?? '') !== plain(names.album!.title)),
      ]
    r.isrcs = [...new Set([...r.isrcs, ...names.isrcs.map(normaliseIsrc)])]
    r.durationSec ??= names.durationSec
    r.origin = 'musicbrainz'
    this.learn(r)
  }

  /** Its official names were looked for, found or not. */
  asked(r: Recording, at: number): void {
    r.askedAt = at
    if (!this.fleeting.has(r.id)) this.save('recordings', r.id, r)
  }

  /** The person does not want it here. It takes its songs with it, and everything said about it. */
  forget(id: RecordingId): Link[] {
    const links = this.linksOf(id)
    for (const l of links) {
      const key = linkKey(l.sourceId, l.track.id)
      this.links.delete(key)
      this.store.remove('links', key)
    }
    this.choices.delete(`recording/${id}`)
    this.store.remove('choices', `recording/${id}`)
    for (const m of [this.byRecording, this.recordings, this.measures, this.known, this.words]) m.delete(id)
    for (const table of ['recordings', 'measures'] as const) this.store.remove(table, id)
    this.fleeting.delete(id)
    this.index.forget(id)
    return links
  }

  private create(track: SourceTrack, fleeting: boolean): RecordingId {
    const r: Recording = {
      id: `rec_${crypto.randomUUID()}`,
      title: '',
      version: { traits: [], by: '', label: '' },
      artistIds: [],
      albumIds: [],
      isrcs: [],
      origin: 'source',
      addedAt: this.now(),
    }
    this.recordings.set(r.id, r)
    if (fleeting) this.fleeting.add(r.id)
    this.describe(r, track)
    return r.id
  }

  /** Fills a recording from the song it was made of. "Artist - Song" is taken apart only when nobody signs the song. */
  private describe(r: Recording, track: SourceTrack): void {
    const ways = readings(track)
    const way = track.artists.length === 0 && ways[1] ? ways[1] : ways[0]
    r.title = way.song
    r.version = way.version
    r.artistIds = [...new Set(way.artists.map((name) => this.artistNamed(name, 'source')))]
    r.albumIds = []
    r.isrcs = []
    r.durationSec = track.durationSec
    r.mbid = track.mbid
    r.artworkUrl = track.artworkUrl
    this.complete(r, track)
    this.learn(r)
  }

  /** Takes from a song what its recording is still missing. */
  private complete(r: Recording, track: SourceTrack): void {
    const before = JSON.stringify(r)
    r.durationSec ??= track.durationSec
    r.artworkUrl ??= track.artworkUrl
    if (track.isrc && !r.isrcs.length) r.isrcs = [normaliseIsrc(track.isrc)]
    if (track.album && r.albumIds.length === 0) {
      const by = track.albumArtist ? [this.artistNamed(track.albumArtist, 'source')] : r.artistIds.slice(0, 1)
      r.albumIds = [this.albumNamed(track.album, by, 'source', { year: track.year, artworkUrl: track.artworkUrl })]
    }
    if (JSON.stringify(r) !== before) this.learn(r)
  }

  private artistNamed(name: string, origin: Artist['origin'], mbid?: string): ArtistId {
    const known = this.artists.get(this.artistByName.get(plain(name))!)
    if (known) {
      if (mbid && !known.mbid && known.origin !== 'user') Object.assign(known, { mbid, name, origin })
      return known.id
    }
    const a: Artist = { id: `art_${crypto.randomUUID()}`, name, origin, ...(mbid && { mbid }) }
    this.register(a)
    return a.id
  }

  /** Two bands may both have a "Grandes éxitos": an album is its title and whose it is. */
  private albumNamed(
    title: string,
    artistIds: ArtistId[],
    origin: Album['origin'],
    more: Partial<Pick<Album, 'mbid' | 'year' | 'artworkUrl'>>,
  ): AlbumId {
    const known = (this.albumsByName.get(plain(title)) ?? [])
      .map((id) => this.albums.get(id)!)
      .find((a) => a.artistIds.some((id) => artistIds.includes(id)))
    if (known) {
      if (known.origin !== 'user')
        Object.assign(known, { ...defined(more), ...defined({ mbid: known.mbid, year: known.year, artworkUrl: known.artworkUrl }) })
      return known.id
    }
    const a: Album = { id: `alb_${crypto.randomUUID()}`, title, artistIds, origin, ...defined(more) }
    this.shelve(a)
    return a.id
  }

  // ---- bookkeeping ----------------------------------------------------------------------------------------------------

  private register(a: Artist): void {
    this.artists.set(a.id, a)
    this.artistByName.set(plain(a.name), a.id)
  }

  private shelve(a: Album): void {
    this.albums.set(a.id, a)
    const name = plain(a.title)
    this.albumsByName.set(name, [...(this.albumsByName.get(name) ?? []), a.id])
  }

  private attach(link: Link): void {
    const key = linkKey(link.sourceId, link.track.id)
    this.links.set(key, link)
    const all = this.byRecording.get(link.recordingId)
    if (all) all.add(key)
    else this.byRecording.set(link.recordingId, new Set([key]))
  }

  private detach(link: Link): void {
    this.byRecording.get(link.recordingId)?.delete(linkKey(link.sourceId, link.track.id))
  }

  /** A recording is new, or has changed: what is derived from it is made again, and it is written down. */
  private learn(r: Recording, stored = false): void {
    this.known.delete(r.id)
    this.words.delete(r.id)
    if (!r.mergedInto) this.index.learn(r)
    if (!stored && !this.fleeting.has(r.id)) this.keep(r.id)
  }

  private knownOf(r: Recording): KnownRecording {
    let k = this.known.get(r.id)
    if (!k)
      this.known.set(
        r.id,
        (k = {
          id: r.id,
          title: r.title,
          version: r.version,
          artists: this.names(r),
          durationSec: r.durationSec,
          isrcs: r.isrcs,
          mbid: r.mbid,
        }),
      )
    return k
  }

  private wordsOf(r: Recording): string {
    let text = this.words.get(r.id)
    if (text === undefined) {
      const said = [r.title, r.version.label, ...this.names(r), ...r.albumIds.map((id) => this.albums.get(id)?.title ?? '')]
      this.words.set(r.id, (text = ` ${plain(said.join(' '))}`))
    }
    return text
  }

  private candidates(track: SourceTrack, heard: readonly Heard[]): KnownRecording[] {
    return [...this.index.like(track, heard)].map((id) => this.knownOf(this.recordings.get(id)!))
  }

  private saveLink(key: LinkKey, link: Link): void {
    if (!this.fleeting.has(link.recordingId)) this.save('links', key, link)
  }

  private save(table: Parameters<Store['put']>[0], key: string, value: unknown): void {
    this.store.put(table, key, value)
  }
}

/** What a choice of source for a recording is filed under. */
const about = (r: Recording, scope: Scope): EntityId[] => (scope === 'recording' ? [r.id] : scope === 'album' ? r.albumIds : r.artistIds)

/** Everything matching looks at: while this does not change, neither does the answer. */
const identity = (t: SourceTrack) => JSON.stringify([t.title, t.versionNote, t.artists, t.isrc, t.mbid, Math.round(t.durationSec ?? 0)])

const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

/**
 * Finds the few recordings a song could possibly be, so that adding a library does not compare every song with every
 * other. Two titles close enough to match share how they begin or one of their rarer words, even with a typo in another.
 */
class Index {
  private readonly posts = new Map<string, Set<RecordingId>>()
  private readonly terms = new Map<RecordingId, string[]>()

  learn(r: Recording): void {
    this.forget(r.id)
    const terms = [begins(r.title), ...wordsIn(r.title), ...r.isrcs.map((i) => `isrc:${i}`), ...(r.mbid ? [`mbid:${r.mbid}`] : [])]
    this.terms.set(r.id, terms)
    for (const t of terms) {
      const post = this.posts.get(t)
      if (post) post.add(r.id)
      else this.posts.set(t, new Set([r.id]))
    }
  }

  forget(id: RecordingId): void {
    for (const t of this.terms.get(id) ?? []) this.posts.get(t)?.delete(id)
    this.terms.delete(id)
  }

  like(track: SourceTrack, heard: readonly Heard[]): Set<RecordingId> {
    const terms = [track.mbid, ...heard.map((h) => h.mbid)].map((id) => `mbid:${id}`)
    if (track.isrc) terms.push(`isrc:${normaliseIsrc(track.isrc)}`)
    for (const way of readings(track)) {
      const size = (word: string) => this.posts.get(word)?.size ?? 0
      const rarest = wordsIn(way.song)
        .filter((w) => size(w) > 0)
        .sort((a, b) => size(a) - size(b))
      terms.push(begins(way.song), ...rarest.slice(0, 2))
    }
    return new Set(terms.flatMap((t) => [...(this.posts.get(t) ?? [])]))
  }
}

const begins = (title: string) => `^${plain(title).slice(0, 3)}`
const wordsIn = (title: string) => [...new Set(plain(title).split(' '))]
