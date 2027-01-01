import { CannotPlay, type DeckAudio, type DeckRequest } from '../../app/library.ts'
import type { Catalogue } from '../catalogue/catalogue.ts'
import type { Link, Recording, RecordingId } from '../catalogue/model.ts'
import type { SourceConnector, SourceId } from '../contract.ts'
import { asSourceError, httpError, racing, SourceError } from '../errors.ts'
import { download, impatient, nameOf } from '../net/download.ts'
import type { Registry } from '../registry.ts'
import type { Keeper } from '../storage/keeper.ts'
import { cannotListen, cannotMix, errorWords, NOBODY_HAS_IT, NOT_IN_CATALOGUE, OTHER_BYTES, playingFrom, refusedWords } from '../words.ts'
import { DeckGate, Refused } from './gate.ts'
import { preference, resolve, SCOPES, type Question, type Refusal } from './resolve.ts'

/** A source that did not give the song. [known]: it could be told beforehand, without asking it. */
interface Trouble {
  sourceId: SourceId
  why: string
  known?: Refusal
  /** It was asked for the sound and could not give it: to listen to, neither. */
  mute?: boolean
}

/** Longest a source may ask to wait before it is better to go on to the next one. */
const WORTH_WAITING_MS = 5000

/**
 * Turns "play this song" into sound from somewhere: it asks `resolve` for the order, tries the sources one after another,
 * and says which one it was when it is not the one the person would expect.
 */
export class Opener {
  private readonly catalogue: Catalogue
  private readonly registry: Registry
  private readonly keeper: Keeper
  private readonly fetch: typeof fetch
  private readonly gate = new DeckGate()
  /** Where each song that went to a deck came from: the ones beside it have to get along with that source. */
  private readonly delivered = new Map<RecordingId, SourceId>()

  constructor(catalogue: Catalogue, registry: Registry, keeper: Keeper, fetch: typeof globalThis.fetch) {
    this.catalogue = catalogue
    this.registry = registry
    this.keeper = keeper
    this.fetch = fetch
  }

  /** Everything there is to know to decide where [r] is played from. */
  question(r: Recording, mode: Question['mode'], neighbours: string[] = []): Question {
    const offers = this.catalogue.linksOf(r.id).map((link) => ({
      sourceId: link.sourceId,
      trackId: link.track.id,
      present: link.present && link.track.playable,
      mixBlock: link.track.mixBlock,
      held: this.holds(link),
    }))
    return {
      offers,
      sources: this.registry.states(),
      chosen: this.catalogue.chosen(r),
      general: this.registry.general(),
      mode,
      neighbours: mode === 'deck' ? this.sourcesOf(neighbours) : [],
    }
  }

  async forDeck(id: string, { audio: wanted, neighbours, signal, onProgress }: DeckRequest): Promise<DeckAudio> {
    const r = this.catalogue.recording(id)
    if (!r) throw new CannotPlay(NOT_IN_CATALOGUE, false)
    // It is in somebody's set, and so are the ones beside it: worth writing down.
    for (const n of [r, ...neighbours.flatMap((x) => this.catalogue.recording(x) ?? [])]) this.catalogue.keep(n.id)

    const q = this.question(r, 'deck', neighbours)
    const { candidates, refused } = resolve(q)
    const troubles: Trouble[] = refused.map(({ sourceId, reason }) => ({ sourceId, why: refusedWords(reason), known: reason }))
    let changed = false
    for (const { sourceId, trackId } of candidates) {
      const link = this.catalogue.link(sourceId, trackId)!
      if (wanted && link.audio && link.audio !== wanted) {
        changed = true
        continue
      }
      try {
        const { bytes, audio } = await this.bytes(link, signal, onProgress)
        if (wanted && audio !== wanted) {
          changed = true
          continue
        }
        const sealed = this.gate.admit(bytes, { audio, source: sourceId, notice: this.notice(q, sourceId, troubles) }, () =>
          this.refusal(r, link, neighbours),
        )
        this.delivered.set(r.id, sourceId)
        return sealed
      } catch (e) {
        if (signal.aborted) throw signal.reason
        troubles.push(this.troubleWith(link, e))
      }
    }
    const mute = new Set(troubles.filter((t) => t.mute).map((t) => t.sourceId))
    const listenable = resolve(this.question(r, 'listen')).candidates.some((c) => !mute.has(c.sourceId))
    if (changed && !troubles.some((t) => !t.known)) throw new CannotPlay(OTHER_BYTES, listenable)
    const reasons = this.named(troubles)
    throw new CannotPlay(reasons.length ? cannotMix(reasons, listenable) : NOBODY_HAS_IT, listenable)
  }

  unseal(audio: DeckAudio): ArrayBuffer {
    return this.gate.unseal(audio)
  }

  /** Why [link] may not go on a deck right now; null when it may. */
  private refusal(r: Recording, link: Link, neighbours: string[]): Refusal | null {
    const { candidates, refused } = resolve(this.question(r, 'deck', neighbours))
    const it = (x: { sourceId: SourceId; trackId: string }) => x.sourceId === link.sourceId && x.trackId === link.track.id
    return candidates.some(it) ? null : (refused.find(it)?.reason ?? 'gone')
  }

  /** An address for an <audio> element. The song does not go through the gate, and nothing here can reach a deck. */
  async toListen(id: string, signal: AbortSignal): Promise<{ url: string; notice?: string; release: () => void }> {
    const r = this.catalogue.recording(id)
    if (!r) throw new CannotPlay(NOT_IN_CATALOGUE, false)
    const q = this.question(r, 'listen')
    const { candidates, refused } = resolve(q)
    const troubles: Trouble[] = refused.map(({ sourceId, reason }) => ({ sourceId, why: refusedWords(reason), known: reason }))
    for (const { sourceId, trackId } of candidates) {
      const link = this.catalogue.link(sourceId, trackId)!
      try {
        const { url, release } = await this.address(link, signal)
        return { url, release, notice: this.notice(q, sourceId, troubles) }
      } catch (e) {
        if (signal.aborted) throw signal.reason
        troubles.push(this.troubleWith(link, e))
      }
    }
    const reasons = this.named(troubles)
    throw new CannotPlay(reasons.length ? cannotListen(reasons) : NOBODY_HAS_IT, false)
  }

  // ---- getting the bytes ----------------------------------------------------------------------------------------------

  private async bytes(
    link: Link,
    signal: AbortSignal,
    onProgress?: (share: number) => void,
  ): Promise<{ bytes: ArrayBuffer; audio: string }> {
    const kept = link.audio && (await this.keeper.get(link.audio))
    if (kept) return { bytes: kept, audio: link.audio! }
    const { connector } = this.registry.get(link.sourceId)!
    const { blob, atHand } = await this.twice(signal, () => this.whole(connector, link, signal, onProgress))
    const bytes = await blob.arrayBuffer()
    const audio = await nameOf(bytes)
    if (!atHand) this.keeper.put(audio, bytes, connector.capabilities.keep)
    this.catalogue.opened(link, audio)
    return { bytes, audio }
  }

  private async whole(
    connector: SourceConnector,
    link: Link,
    signal: AbortSignal,
    onProgress?: (share: number) => void,
  ): Promise<{ blob: Blob; atHand: boolean }> {
    const wait = impatient(signal)
    const progress = (received: number, total?: number) => {
      wait.alive()
      if (total) onProgress?.(Math.min(1, received / total))
    }
    try {
      const playable = await racing(
        connector.getPlayable(link.track.id, { purpose: 'deck', signal: wait.signal, onProgress: progress }),
        wait.signal,
      )
      // Whatever the connector claims, what sounds in somebody else's player never enters a deck.
      if (playable.kind === 'external-player') throw new Refused('no-mixing')
      if (playable.kind === 'blob') return { blob: playable.blob, atHand: playable.atHand ?? false }
      wait.done()
      return {
        blob: await download(playable.url, {
          signal,
          onProgress: progress,
          sizeBytes: playable.sizeBytes ?? link.track.sizeBytes,
          fetch: this.fetch,
        }),
        atHand: false,
      }
    } finally {
      wait.done()
    }
  }

  private async address(link: Link, signal: AbortSignal): Promise<{ url: string; release: () => void }> {
    const local = (blob: Blob) => {
      const url = URL.createObjectURL(blob)
      return { url, release: () => URL.revokeObjectURL(url) }
    }
    const kept = link.audio && (await this.keeper.get(link.audio))
    if (kept) return local(new Blob([kept], { type: link.track.mimeType }))
    const { connector } = this.registry.get(link.sourceId)!
    return this.twice(signal, async () => {
      const wait = impatient(signal)
      try {
        const playable = await racing(
          connector.getPlayable(link.track.id, { purpose: 'listen', signal: wait.signal, onProgress: wait.alive }),
          wait.signal,
        )
        if (playable.kind === 'external-player') throw new SourceError('unsupported-format', 'it only sounds in its own player')
        if (playable.kind === 'blob') return local(playable.blob)
        // An <audio> element would fail later and without a word, when there is nobody left to go on to the next source.
        await knock(playable.url, wait.signal, this.fetch)
        return { url: playable.url, release: () => {} }
      } finally {
        wait.done()
      }
    })
  }

  /** Once more, with a new address: the one before may have run out, and a line that broke halfway often holds the next time. */
  private async twice<T>(signal: AbortSignal, f: () => Promise<T>): Promise<T> {
    try {
      return await f()
    } catch (e) {
      if (signal.aborted || e instanceof Refused) throw e
      const { code, retryAfterMs = 0 } = asSourceError(e)
      // One that asks for a break and does not say how long is not asked again at once.
      const soon = retryAfterMs > 0 && retryAfterMs <= WORTH_WAITING_MS
      const curable = code === 'unauthorised' || code === 'offline' || code === 'broken' || (code === 'rate-limited' && soon)
      if (!curable) throw e
      if (retryAfterMs) await racing(new Promise((r) => setTimeout(r, retryAfterMs)), signal)
      return f()
    }
  }

  // ---- telling --------------------------------------------------------------------------------------------------------

  private troubleWith(link: Link, e: unknown): Trouble {
    if (e instanceof Refused) return { sourceId: link.sourceId, why: refusedWords(e.reason) }
    const error = asSourceError(e, link.sourceId)
    if (error.code === 'unavailable') this.catalogue.lost(link)
    console.warn(`[sources] ${link.sourceId}: ${error.code}: ${error.message}`)
    return { sourceId: link.sourceId, why: errorWords(error), mute: true }
  }

  /**
   * Only when it is news: a source that failed just now, or one the person chose for this very song. That the first of the
   * general order may never be mixed is not said every time.
   */
  private notice(q: Question, used: SourceId, troubles: Trouble[]): string | undefined {
    const order = preference(q)
    const before = order.slice(0, order.indexOf(used))
    const news = before.flatMap(
      (id) => troubles.find((t) => t.sourceId === id && (!t.known || (t.known !== 'off' && SCOPES.some((s) => q.chosen[s] === id)))) ?? [],
    )[0]
    return news && playingFrom(this.name(used), this.name(news.sourceId), news.why)
  }

  private named(troubles: Trouble[]): { name: string; why: string }[] {
    const bySource = new Map(troubles.map((t) => [t.sourceId, t]))
    return [...bySource.values()].flatMap((t) => (this.registry.get(t.sourceId) ? { name: this.name(t.sourceId), why: t.why } : []))
  }

  private name(id: SourceId): string {
    return this.registry.get(id)?.connector.name ?? id
  }

  private holds(link: Link): boolean {
    return this.registry.get(link.sourceId)?.connector.holds?.(link.track.id) || (link.audio !== undefined && this.keeper.has(link.audio))
  }

  private sourcesOf(ids: string[]): SourceId[] {
    return ids.flatMap((id) => {
      const r = this.catalogue.recording(id)
      if (!r) return []
      return this.delivered.get(r.id) ?? resolve(this.question(r, 'deck')).candidates[0]?.sourceId ?? []
    })
  }
}

/** Asks whether a song is there, without having it sent. */
async function knock(url: string, signal: AbortSignal, fetch: typeof globalThis.fetch): Promise<void> {
  const response = await fetch(url, { method: 'HEAD', signal })
  // Some servers do not take that question. Then it is found out by playing it.
  if (response.status === 405 || response.status === 501) return
  const failure = httpError(response, new URL(url, globalThis.location?.href).host)
  if (failure) throw failure
}
