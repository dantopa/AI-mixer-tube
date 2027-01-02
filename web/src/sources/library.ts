import { isLink } from '../app/library.ts'
import type { DeckAudio, DeckRequest, Doubt, Finding, Library, Offer, PluginOffer, Scope, Source, Tune } from '../app/library.ts'
import type { Catalogue } from './catalogue/catalogue.ts'
import type { Covers } from './catalogue/covers.ts'
import type { Recording } from './catalogue/model.ts'
import type { Scanner } from './catalogue/scanner.ts'
import type { ConnectionStatus, Handover, SourceConnector, SourceId, SourceTrack } from './contract.ts'
import { asSourceError, isAbort, racing, withTimeout } from './errors.ts'
import { plain } from './mapping/names.ts'
import type { Enricher } from './metadata/enricher.ts'
import type { InstalledPlugin } from './plugins/index.ts'
import type { Registry } from './registry.ts'
import type { Opener } from './resolve/opener.ts'
import { resolve, SCOPES } from './resolve/resolve.ts'
import type { Keeper } from './storage/keeper.ts'
import type { Store } from './storage/store.ts'
import { errorWords, EXPIRED, failedAt, NOT_SAVED, OF_YOURS, refusedWords } from './words.ts'

/** How long one source may keep a search waiting. The others are already on the screen. */
const SEARCH_MS = 10_000
/** Nobody is looking at the screen for these. */
const SIMILAR_MS = 20_000
const FOUND_HERE = 30

/** What this layer can do beyond what the interface asks of it so far. */
export interface LibraryExtras {
  /** Out of the catalogue, with its copy if there is one. */
  forget(tune: string): Promise<void>
  /** Resolves when everything is written down. */
  settled(): Promise<void>
}

export interface Parts {
  store: Store
  catalogue: Catalogue
  registry: Registry
  scanner: Scanner
  opener: Opener
  keeper: Keeper
  covers: Covers
  enricher: Enricher | null
}

/** The door between the app and everything in this folder: it translates, and decides nothing. */
export class SourceLibrary implements Library, LibraryExtras {
  private readonly p: Parts
  private readonly listeners = new Set<() => void>()
  /** Goes up with every change: a view made at another revision has to be made again. */
  private revision = 0
  private readonly views = new Map<string, { revision: number; tune: Tune }>()
  private telling = false
  private leftOut: Handover['refused'] = []

  constructor(parts: Parts) {
    this.p = parts
    const { store, registry, scanner, covers, enricher } = parts
    const changed = () => this.changed()
    registry.onChange = () => {
      scanner.resume()
      changed()
    }
    scanner.onChange = covers.onChange = store.onFailure = changed
    if (enricher) enricher.onChange = changed
    scanner.resume()
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  // ---- songs ----------------------------------------------------------------------------------------------------------

  /** The same object for as long as nothing about the song changes. */
  tune(id: string): Tune | undefined {
    const seen = this.views.get(id)
    if (seen?.revision === this.revision) return seen.tune
    const r = this.p.catalogue.recording(id)
    if (!r) return undefined
    const made = this.describe(id, r)
    const tune = seen && JSON.stringify(seen.tune) === JSON.stringify(made) ? seen.tune : made
    this.views.set(id, { revision: this.revision, tune })
    return tune
  }

  recent(limit: number): Tune[] {
    return this.tunes(this.p.catalogue.recent(limit))
  }

  async addFiles(files: File[]): Promise<{ tunes: Tune[]; refused: { name: string; why: string }[] }> {
    this.leftOut = []
    const taker = this.p.registry.list().find(({ connector }) => connector.take)?.connector
    if (!taker) return { tunes: [], refused: files.map(({ name }) => ({ name, why: refusedWords('off') })) }
    return this.receive(taker, await taker.take!(files))
  }

  /** The connector is called before anything is waited for: past the tap, browsers do not let it open its window. */
  async pick(source: string): Promise<Tune[]> {
    this.leftOut = []
    const connector = this.connector(source)
    try {
      return this.receive(connector, await connector.pick!()).tunes
    } catch (e) {
      // Closing the chooser is an answer, not a failure.
      if (isAbort(e)) return []
      throw this.inWords(connector, e)
    }
  }

  async search(text: string, signal: AbortSignal, onFinding: (f: Finding) => void): Promise<void> {
    const { catalogue } = this.p
    signal.throwIfAborted()
    // Order of discovery: what is on the screen never moves under the finger that is about to touch it.
    const found = new Set(catalogue.find(text, FOUND_HERE).map((r) => r.id))
    const failed: Finding['failed'] = []
    let list: string | undefined
    const link = isLink(text)
    const asked = this.awake().filter((c) => c.capabilities.search && c.search && (!link || c.capabilities.links))
    const waiting = new Set(asked.map((c) => c.name))
    const report = () =>
      onFinding({
        tunes: [...found].flatMap((id) => this.tune(id) ?? []),
        ...(list && { list }),
        waiting: [...waiting],
        failed: [...failed],
      })
    report()
    await Promise.all(
      asked.map(async (connector) => {
        const limit = withTimeout(SEARCH_MS, signal)
        try {
          const page = await racing(connector.search!({ text }, limit), limit)
          if (signal.aborted) return
          for (const track of page.tracks) found.add(catalogue.add(connector.id, track, { fleeting: true }).recordingId)
          if (link) list ??= page.list?.name
        } catch (e) {
          if (signal.aborted) return
          const error = asSourceError(e, connector.id)
          console.warn(`[sources] searching ${connector.id}: ${error.code}: ${error.message}`)
          failed.push({ source: connector.id, name: connector.name, why: errorWords(error) })
        }
        waiting.delete(connector.name)
        this.revision++
        report()
      }),
    )
    signal.throwIfAborted()
  }

  async similar(tune: string, except: string[], signal: AbortSignal): Promise<Tune[]> {
    const { catalogue } = this.p
    const r = catalogue.recording(tune)
    if (!r) return []
    const own = new Map(catalogue.linksOf(r.id).map((l) => [l.sourceId, l.track.id]))
    // Whoever has the song knows it best; the others go by its name.
    const asked = this.awake()
      .filter((c) => c.capabilities.similar && c.similar)
      .sort((a, b) => Number(own.has(b.id)) - Number(own.has(a.id)))
    const songOf = (id: string) => plain(catalogue.recording(id)?.title ?? '')
    const known = new Set([tune, ...except].map(songOf))
    let failure: Error | undefined
    for (const connector of asked) {
      const limit = withTimeout(SIMILAR_MS, signal)
      try {
        const id = own.get(connector.id)
        const seed = { ...(id && { id }), title: r.title, artists: catalogue.names(r), durationSec: r.durationSec }
        const { tracks } = await racing(connector.similar!(seed, limit), limit)
        const found = new Map<string, string>()
        for (const track of tracks) {
          const { recordingId } = catalogue.add(connector.id, track, { fleeting: true })
          const song = songOf(recordingId)
          if (!known.has(song) && !found.has(song)) found.set(song, recordingId)
        }
        this.revision++
        if (found.size > 0) return [...found.values()].flatMap((x) => this.tune(x) ?? [])
      } catch (e) {
        signal.throwIfAborted()
        failure = this.inWords(connector, e)
      }
    }
    if (failure) throw failure
    return []
  }

  choose(tune: string, scope: Scope, source: string | null): void {
    const r = this.p.catalogue.recording(tune)
    if (!r) return
    this.p.catalogue.choose(r, scope, source)
    this.changed()
  }

  heard(tune: string, { bpm, key }: { bpm: number; key?: { tonic: number; minor: boolean } }): void {
    const { catalogue } = this.p
    const r = catalogue.recording(tune)
    if (!r) return
    const from = { origin: 'analysis', confidence: 0.95, at: Date.now() } as const
    catalogue.measure(r.id, { kind: 'bpm', value: bpm, ...from })
    if (key) catalogue.measure(r.id, { kind: 'key', value: { tonic: key.tonic, mode: key.minor ? 'minor' : 'major' }, ...from })
  }

  // ---- playing --------------------------------------------------------------------------------------------------------

  async openForDeck(tune: string, request: DeckRequest): Promise<DeckAudio> {
    try {
      return await this.p.opener.forDeck(tune, request)
    } finally {
      this.changed()
    }
  }

  unseal(audio: DeckAudio): ArrayBuffer {
    return this.p.opener.unseal(audio)
  }

  async openToListen(tune: string, signal: AbortSignal): Promise<{ url: string; notice?: string; release: () => void }> {
    try {
      return await this.p.opener.toListen(tune, signal)
    } finally {
      this.changed()
    }
  }

  // ---- sources --------------------------------------------------------------------------------------------------------

  sources(): Source[] {
    const { registry, scanner } = this.p
    return registry.list().map(({ connector, mix, plugin }) => {
      const { id, name, blurb = OF_YOURS, here = false, connects = false, capabilities: can } = connector
      const status = connector.status()
      return {
        id,
        name,
        blurb,
        state: status.state,
        detail: detailOf(status),
        account: status.state === 'ready' ? status.account : undefined,
        wake: connector.wake?.(),
        enabled: registry.isOn(id),
        here,
        // A permission that ran out is renewed with the same tap, even where nothing had to be connected at first.
        connects: connects || status.state === 'expired',
        searches: can.search,
        links: can.search && can.links === true,
        similar: can.similar === true,
        picks: can.pick,
        scans: can.libraryScan,
        mixes: mix,
        scan: scanner.state(id),
        plugin,
      }
    })
  }

  async connect(source: string): Promise<void> {
    const connector = this.connector(source)
    try {
      await connector.connect()
    } catch (e) {
      if (!isAbort(e)) throw this.inWords(connector, e)
    } finally {
      this.p.registry.onChange()
    }
  }

  async disconnect(source: string): Promise<void> {
    await this.connector(source).disconnect()
    this.changed()
  }

  setEnabled(source: string, on: boolean): void {
    this.p.registry.setEnabled(source, on)
  }

  setOrder(sources: string[]): void {
    this.p.registry.setOrder(sources)
  }

  scan(source: string, on: boolean): void {
    this.p.scanner.set(source, on)
  }

  // ---- plugins --------------------------------------------------------------------------------------------------------

  async inspectPlugin(address: string): Promise<PluginOffer> {
    return (await import('./plugins/index.ts')).inspectPlugin(address)
  }

  async installPlugin(offer: PluginOffer, granted: { mix: boolean; settings: Record<string, string> }): Promise<void> {
    const { approvePlugin } = await import('./plugins/index.ts')
    const installed = approvePlugin(offer, granted)
    const connector = await this.launch(installed)
    this.p.store.put('plugins', connector.id, installed)
    await this.connect(connector.id)
  }

  /** Its songs stay in the catalogue, waiting for somebody else to have them. */
  async removePlugin(source: string): Promise<void> {
    const { registry, scanner, store } = this.p
    if (!registry.get(source)?.plugin) return
    scanner.set(source, false)
    await registry
      .get(source)!
      .connector.disconnect()
      .catch(() => {})
    registry.remove(source)
    store.remove('plugins', source)
  }

  /** Starts a plugin that is already installed. */
  async launch(installed: InstalledPlugin): Promise<SourceConnector> {
    const { launchPlugin } = await import('./plugins/index.ts')
    const connector = launchPlugin(installed)
    this.p.registry.add(connector, { mayMix: installed.granted.mix, plugin: true })
    return connector
  }

  // ---- what only the person can say -----------------------------------------------------------------------------------

  doubts(): Doubt[] {
    return this.p.catalogue.doubts().flatMap((link) => {
      const tune = this.tune(link.recordingId)
      const maybe = link.suggestions.flatMap((s) => this.tune(s.recordingId) ?? [])
      return tune && maybe.length ? [{ source: link.sourceId, track: link.track.id, tune, maybe }] : []
    })
  }

  same({ source, track }: Pick<Doubt, 'source' | 'track'>, tune: string): void {
    const link = this.p.catalogue.link(source, track)
    const target = this.p.catalogue.recording(tune)
    if (link && target) this.p.catalogue.same(link, target.id)
    this.changed()
  }

  different({ source, track }: Pick<Doubt, 'source' | 'track'>): Tune {
    const link = this.p.catalogue.link(source, track)
    if (!link) throw new Error('There is no such song')
    this.p.catalogue.different(link)
    this.changed()
    return this.tune(link.recordingId)!
  }

  keep(tunes: string[]): void {
    for (const id of tunes) {
      const r = this.p.catalogue.recording(id)
      if (r) this.p.catalogue.keep(r.id)
    }
  }

  async forget(tune: string): Promise<void> {
    const r = this.p.catalogue.recording(tune)
    if (!r) return
    const links = this.p.catalogue.forget(r.id)
    this.views.delete(tune)
    this.changed()
    await Promise.all(links.map((l) => this.p.registry.get(l.sourceId)?.connector.forget?.(l.track.id)))
  }

  refusals(): { name: string; why: string }[] {
    return this.leftOut
  }

  kept(): number {
    return this.p.keeper.used
  }

  letGo(): Promise<void> {
    return this.p.keeper.clear().then(() => this.changed())
  }

  trouble(): string | undefined {
    return this.p.store.failure ? NOT_SAVED : undefined
  }

  settled(): Promise<void> {
    return this.p.store.flush()
  }

  // ---------------------------------------------------------------------------------------------------------------------

  /** The sources that can be asked for something right now, in the person's order. */
  private awake(): SourceConnector[] {
    const { registry } = this.p
    return registry.list().flatMap(({ connector: c }) => (registry.isOn(c.id) && c.status().state === 'ready' ? [c] : []))
  }

  private connector(id: SourceId): SourceConnector {
    const found = this.p.registry.get(id)
    if (!found) throw new Error(`There is no source called ${id}`)
    return found.connector
  }

  /** What went wrong as something to be read. The detail stays in the log. */
  private inWords(connector: SourceConnector, e: unknown): Error {
    const error = asSourceError(e, connector.id)
    console.warn(`[sources] ${connector.id}: ${error.code}: ${error.message}`)
    return new Error(failedAt(connector.name, errorWords(error)), { cause: error })
  }

  private receive(connector: SourceConnector, { tracks, refused }: Handover): { tunes: Tune[]; refused: Handover['refused'] } {
    const { catalogue } = this.p
    this.leftOut = refused
    const ids = new Set(tracks.map((t: SourceTrack) => catalogue.add(connector.id, t).recordingId))
    this.changed()
    return { tunes: [...ids].flatMap((id) => this.tune(id) ?? []), refused }
  }

  private tunes(rs: Recording[]): Tune[] {
    return rs.flatMap((r) => this.tune(r.id) ?? [])
  }

  private describe(id: string, r: Recording): Tune {
    const { catalogue, covers, enricher } = this.p
    enricher?.want(r)
    const offers = this.offers(r)
    const album = r.albumIds[0] ? catalogue.album(r.albumIds[0]) : undefined
    // Credit goes to whoever it would be played from.
    const first = offers.find((o) => o.mixable) ?? offers.find((o) => o.available)
    const credit = first && catalogue.linksOf(r.id).find((l) => l.sourceId === first.source && l.track.credit)?.track.credit
    return {
      id,
      title: r.title,
      ...(r.version.label && { version: r.version.label }),
      artist: catalogue.names(r).join(', '),
      ...(album && { album: album.title }),
      ...(r.durationSec !== undefined && { seconds: r.durationSec }),
      ...defined({ cover: covers.url(r.artworkUrl ?? album?.artworkUrl), credit }),
      offers,
    }
  }

  /** One per source, in the order they would be tried for a deck; then what can only be listened to; then what cannot. */
  private offers(r: Recording): Offer[] {
    const { opener, registry, catalogue } = this.p
    const question = opener.question(r, 'deck')
    const deck = resolve(question)
    const listen = resolve({ ...question, mode: 'listen' })
    const sources = new Set(
      [...deck.candidates, ...listen.candidates, ...listen.refused, ...catalogue.linksOf(r.id)].map((x) => x.sourceId),
    )
    return [...sources].flatMap((source): Offer[] => {
      const connector = registry.get(source)?.connector
      if (!connector) return []
      const from = (x: { sourceId: SourceId }) => x.sourceId === source
      const mixable = deck.candidates.some(from)
      const available = listen.candidates.some(from)
      const reason = mixable ? undefined : (deck.refused.find(from) ?? listen.refused.find(from))?.reason
      const chosenFor = SCOPES.find((s) => question.chosen[s] === source)
      return [
        {
          source,
          name: connector.name,
          available,
          mixable,
          ...(reason && { why: refusedWords(reason) }),
          ...(chosenFor && { chosenFor }),
        },
      ]
    })
  }

  /** Listeners hear about it once, however many things changed. */
  private changed(): void {
    this.revision++
    if (this.telling) return
    this.telling = true
    queueMicrotask(() => {
      this.telling = false
      for (const l of this.listeners) l()
    })
  }
}

function detailOf(s: ConnectionStatus): string | undefined {
  switch (s.state) {
    case 'needs-setup':
      return s.missing
    case 'failed':
      return s.reason
    case 'expired':
      return EXPIRED
    case 'ready':
      return s.note
    default:
      return undefined
  }
}

const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
