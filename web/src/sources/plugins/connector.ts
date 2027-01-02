import type { ConnectionStatus, SourceConnector } from '../contract.ts'
import { asSourceError, isAbort, racing, SourceError } from '../errors.ts'
import { readAccount, readPlayable, readScanPage, readSearchPage } from './answers.ts'
import { openCage, type OpenLine } from './cage.ts'
import { homeIsClosed } from './home.ts'
import { isAtHome } from './hosts.ts'
import type { InstalledPlugin } from './inspect.ts'
import { LIMITS, NoCage, Session, type Limits, type Question } from './session.ts'
import type { PluginManifest } from './manifest.ts'
import { sentence, WORDS } from './words.ts'

/** Failures in a row after which a plugin is turned off: one that hangs would otherwise make every search wait for it. */
const STRIKES = 3

/**
 * An installed plugin as a source like any other. Its code only runs while something is being asked of it; if it hangs or
 * talks nonsense it is stopped and started afresh, and after three times in a row it stays off until the person says so.
 */
export function launchPlugin(installed: InstalledPlugin, open: OpenLine = openCage, limits: Limits = LIMITS): SourceConnector {
  const { manifest, granted, hosts } = installed
  const id = pluginSourceId(manifest.id)
  const listeners = new Set<(s: ConnectionStatus) => void>()
  let status: ConnectionStatus = missing(manifest, granted.settings) ?? { state: 'ready' }
  let session: Session | null = null
  let strikes = 0
  /** The program it speaks for did not answer the last time. */
  let asleep = false

  const become = (next: ConnectionStatus) => {
    status = next
    for (const l of listeners) l(next)
  }
  const turnOff = (reason: string) => {
    session?.stop()
    session = null
    become({ state: 'failed', reason })
  }
  const sleeps = (now: boolean) => {
    if (asleep === (asleep = now && manifest.wake !== undefined)) return
    for (const l of listeners) l(status)
  }
  const strike = (why: unknown) => {
    console.warn(`[${id}] ${why instanceof Error ? why.message : String(why)}`)
    if (why instanceof NoCage) turnOff(WORDS.noCage)
    else if (++strikes >= STRIKES) turnOff(WORDS.struckOut)
  }
  const running = (): Session => {
    if (session && !session.over) return session
    return (session = new Session(
      open,
      hosts,
      { code: installed.code, sha256: installed.sha256, settings: granted.settings },
      limits,
      strike,
    ))
  }

  /** One question, start to end: every failure comes out as a `SourceError`, except the caller's own cancellation. */
  async function ask<T>(question: Question, read: (value: unknown) => T, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    if (status.state !== 'ready') throw new SourceError('unavailable', 'the plugin is off', { sourceId: id })
    const mine = running()
    const work = mine.ask(question, signal)
    let value: unknown
    try {
      value = await (signal ? racing(work, signal) : work)
    } catch (e) {
      if (isAbort(e)) throw e
      // It answered, although with a "no": it is alive.
      if (!mine.over) strikes = 0
      let failure = e instanceof NoCage ? new SourceError('unavailable', e.message, { sourceId: id }) : asSourceError(e, id)
      // The plugin cannot know: to it, a server that is off and a browser that says no look the same.
      const closed = failure.code === 'offline' && hosts.some(isAtHome) && (await homeIsClosed())
      if (closed) failure = new SourceError('offline', failure.message, { sourceId: id, words: WORDS.closed, cause: e })
      sleeps(failure.code === 'offline' && !closed)
      // For whoever is writing the plugin.
      console.debug(`[${id}] ${question.method}: ${failure.code}: ${failure.message}`)
      throw failure
    }
    try {
      const answer = read(value)
      strikes = 0
      sleeps(false)
      return answer
    } catch (e) {
      strike(e)
      throw asSourceError(e, id)
    }
  }

  return {
    id,
    name: manifest.name,
    ...(manifest.blurb && { blurb: manifest.blurb }),
    connects: true,
    apiVersion: manifest.apiVersion,
    capabilities: { ...manifest.capabilities, pick: false, canMix: manifest.capabilities.canMix && granted.mix },
    status: () => status,

    async connect(signal) {
      const lacking = missing(manifest, granted.settings)
      if (lacking) {
        become(lacking)
        return lacking
      }
      strikes = 0
      status = { state: 'ready' }
      try {
        const methods = await (signal ? racing(running().methods(), signal) : running().methods())
        // At home the browser asks first, and somebody has to read it.
        const limit = limits.connect * (hosts.some(isAtHome) ? 3 : 1)
        const greet = () => ask({ method: 'connect', args: [], limit }, readAccount, signal)
        const account = methods.has('connect') ? await (manifest.wake ? patiently(greet, limits.wake) : greet()) : undefined
        become({ state: 'ready', ...(account && { account }) })
      } catch (e) {
        if (isAbort(e)) throw e
        // Turned off on the way: the reason is already there. And a program that is asleep may wake up at any time: it is asked
        // again with every search.
        if (status.state === 'ready' && !asleep)
          become({ state: 'failed', reason: !session || session.over ? WORDS.crashed : inWords(asSourceError(e, id), hosts) })
      }
      return status
    },

    async disconnect() {
      session?.stop()
      session = null
      become({ state: 'disconnected' })
    },

    ...(manifest.capabilities.search && {
      search: (query, signal) => ask({ method: 'search', args: [query], limit: limits.search }, (v) => readSearchPage(v, hosts), signal),
    }),
    ...(manifest.capabilities.similar && {
      similar: (seed, signal) => ask({ method: 'similar', args: [seed], limit: limits.similar }, (v) => readSearchPage(v, hosts), signal),
    }),
    ...(manifest.capabilities.libraryScan && {
      scan: (cursor, signal) => ask({ method: 'scan', args: [cursor], limit: limits.scan }, (v) => readScanPage(v, hosts), signal),
    }),

    getPlayable: (trackId, { purpose, signal, onProgress }) =>
      ask(
        { method: 'getPlayable', args: [trackId], extra: { purpose }, limit: limits.getPlayable, onProgress },
        (v) => readPlayable(v, hosts),
        signal,
      ),

    ...(manifest.wake && { wake: () => (asleep ? manifest.wake : undefined) }),

    onStatus(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } satisfies SourceConnector
}

/** A program that was just started takes a moment to answer. */
async function patiently<T>(greet: () => Promise<T>, ms: number): Promise<T> {
  for (const until = Date.now() + ms; ;) {
    try {
      return await greet()
    } catch (e) {
      if (!(e instanceof SourceError && e.code === 'offline') || Date.now() > until) throw e
    }
    await new Promise((go) => setTimeout(go, 500))
  }
}

/** Plugins have a drawer of their own among the ids: none can pass for one of the app's sources. */
export const pluginSourceId = (id: string): string => `plugin.${id}`

function missing(manifest: PluginManifest, settings: Record<string, string>): ConnectionStatus | null {
  const lacking = manifest.settings.filter((s) => s.required && !settings[s.key])
  return lacking.length ? { state: 'needs-setup', missing: lacking.map((s) => s.label).join(', ') } : null
}

/** Why it did not connect, for the person who typed the address and the password. The plugin itself is fine: it said so. */
function inWords(e: SourceError, hosts: readonly string[]): string {
  if (e.words) return sentence(e.words)
  switch (e.code) {
    case 'unauthorised':
      return WORDS.unauthorised
    case 'offline':
      if (globalThis.location?.protocol === 'https:' && hosts.some((h) => h.startsWith('http:'))) return WORDS.unreachedInsecure
      return hosts.some(isAtHome) ? WORDS.unreachedAtHome : WORDS.unreached
    case 'timeout':
      return WORDS.tooSlow
    case 'rate-limited':
      return WORDS.asksForABreak
    default:
      return WORDS.notWhatIExpected
  }
}
