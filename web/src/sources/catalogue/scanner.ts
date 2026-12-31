import type { SourceId } from '../contract.ts'
import { asSourceError, isAbort, racing, withTimeout } from '../errors.ts'
import type { Registry } from '../registry.ts'
import type { Store } from '../storage/store.ts'
import type { Catalogue } from './catalogue.ts'
import type { ScanState } from './model.ts'

export interface ScannerLimits {
  /** Longest a page may take. */
  page: number
  /** First wait after a failure; it doubles each time, up to [patience]. */
  wait: number
  patience: number
  /** Failures in a row after which it stops insisting until somebody asks again. */
  insists: number
}

const LIMITS: ScannerLimits = { page: 60_000, wait: 3000, patience: 300_000, insists: 8 }

/** Songs added in one go before letting the page breathe. */
const GULP = 50

/**
 * Goes over whole libraries in the background, page by page, writing down where it is after each one: closing the app in
 * the middle of ten thousand songs costs at most one page.
 */
export class Scanner {
  private readonly catalogue: Catalogue
  private readonly registry: Registry
  private readonly store: Store
  private readonly limits: ScannerLimits
  private readonly states = new Map<SourceId, ScanState>()
  private readonly running = new Map<SourceId, AbortController>()
  onChange: () => void = () => {}

  private constructor(catalogue: Catalogue, registry: Registry, store: Store, limits: Partial<ScannerLimits>) {
    this.catalogue = catalogue
    this.registry = registry
    this.store = store
    this.limits = { ...LIMITS, ...limits }
  }

  static async open(catalogue: Catalogue, registry: Registry, store: Store, limits: Partial<ScannerLimits> = {}): Promise<Scanner> {
    const s = new Scanner(catalogue, registry, store, limits)
    for (const [id, state] of await store.all<ScanState>('scans')) s.states.set(id, state)
    return s
  }

  state(id: SourceId): { found: number; total?: number; running: boolean } | undefined {
    const s = this.states.get(id)
    return s && { found: s.found, ...(s.total !== undefined && { total: s.total }), running: this.running.has(id) }
  }

  /** Starts, goes on or stops. Stopping keeps the place. */
  set(id: SourceId, on: boolean): void {
    if (on) {
      const s = this.states.get(id)
      this.save(s?.cursor ? { ...s, wanted: true } : { sourceId: id, wanted: true, found: 0, startedAt: this.catalogue.now() })
      this.resume()
    } else {
      const s = this.states.get(id)
      if (s) this.save({ ...s, wanted: false })
      this.running.get(id)?.abort()
    }
    this.onChange()
  }

  /** Goes on with everything that was left halfway and can go on now: at the start, and whenever a source comes back. */
  resume(): void {
    for (const { sourceId, wanted } of this.states.values()) {
      if (!wanted || this.running.has(sourceId) || !this.canScan(sourceId)) continue
      const stop = new AbortController()
      this.running.set(sourceId, stop)
      void this.run(sourceId, stop.signal).finally(() => {
        this.running.delete(sourceId)
        this.onChange()
      })
    }
  }

  private canScan(id: SourceId): boolean {
    const r = this.registry.get(id)
    return (
      r?.connector.scan !== undefined &&
      r.connector.capabilities.libraryScan &&
      this.registry.isOn(id) &&
      r.connector.status().state === 'ready'
    )
  }

  private async run(id: SourceId, signal: AbortSignal): Promise<void> {
    let failures = 0
    while (!signal.aborted && this.canScan(id)) {
      const state = this.states.get(id)!
      try {
        const limit = withTimeout(this.limits.page, signal)
        const page = await racing(this.registry.get(id)!.connector.scan!(state.cursor, limit), limit)
        for (let i = 0; i < page.tracks.length; i++) {
          if (i > 0 && i % GULP === 0) await pause(0, signal)
          this.catalogue.add(id, page.tracks[i])
        }
        failures = 0
        const found = state.found + page.tracks.length
        const next: ScanState = { ...state, cursor: page.next, found, total: page.total ?? state.total }
        if (page.next === undefined) {
          // Seen from start to end: what did not show up is not there any more.
          this.catalogue.sweep(id, state.startedAt)
          this.save({ ...next, wanted: false, finishedAt: this.catalogue.now() })
          return
        }
        this.save({ ...next, wanted: !signal.aborted })
        this.onChange()
      } catch (e) {
        if (signal.aborted) return
        if (isAbort(e)) continue
        const error = asSourceError(e, id)
        console.warn(`[sources] scanning ${id}: ${error.code}: ${error.message}`)
        // Without permission it goes on by itself the day the source is connected again.
        if (error.code === 'unauthorised') return
        if (++failures >= this.limits.insists) return this.save({ ...this.states.get(id)!, wanted: false })
        await pause(error.retryAfterMs ?? Math.min(this.limits.patience, this.limits.wait * 2 ** (failures - 1)), signal)
      }
    }
  }

  private save(s: ScanState): void {
    this.states.set(s.sourceId, s)
    this.store.put('scans', s.sourceId, s)
  }
}

/** Resolves early, without complaint, when it is stopped. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const end = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', end)
      resolve()
    }
    const timer = setTimeout(end, ms)
    signal.addEventListener('abort', end)
    if (signal.aborted) end()
  })
