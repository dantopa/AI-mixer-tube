import { SourceError } from '../errors.ts'
import { holds, type OpenLine, type Line } from './cage.ts'
import { sha256 } from './pin.ts'
import { readMessage, type FromPlugin, type Method } from './wire.ts'

/** Milliseconds. */
export interface Limits {
  /** To be up and answering, cage included. */
  launch: number
  connect: number
  /** For a program that the person has just started to answer. */
  wake: number
  search: number
  similar: number
  scan: number
  /** Of silence, for all of them: a long download that keeps telling how far it is may go on for [longest]. */
  getPlayable: number
  longest: number
  /** With nothing asked for this long it is put to sleep: it gets no time for things nobody asked for. */
  idle: number
}

export const LIMITS: Limits = {
  launch: 10_000,
  connect: 15_000,
  wake: 15_000,
  search: 8_000,
  similar: 15_000,
  scan: 30_000,
  getPlayable: 20_000,
  longest: 600_000,
  idle: 60_000,
}

/** The plugin's own signal fires at this share of the limit, so that a well-made one can say "my server is down" itself. */
const PATIENCE = 0.85
/** A clock that rings this late did not measure the plugin: the page was asleep (a locked phone, a frozen tab). */
const ASLEEP = 3_000
/** Messages a plugin may send: per second on average, and in one burst. Beyond that it is drowning the page. */
const TALK = { rate: 100, burst: 300 }

/** The browser cannot keep a plugin in. Nothing to do with the plugin itself. */
export class NoCage extends Error {
  constructor() {
    super('a forbidden request got out of the cage, or could not be tried')
    this.name = 'NoCage'
  }
}

/** What runs in a session. */
export interface Tenant {
  code: string
  sha256: string
  settings: Record<string, string>
}

export interface Question {
  method: Method
  args: unknown[]
  extra?: { purpose: 'deck' | 'listen' }
  limit: number
  onProgress?: (received: number, total?: number) => void
}

interface Call {
  resolve(value: unknown): void
  reject(e: unknown): void
  heard(received: number, total?: number): void
  /** Stops its clocks and forgets its signal. */
  close(): void
}

/** One life of a plugin, from its cage being built to its end. It dies by hanging, by talking nonsense, or when told to. */
export class Session {
  private readonly line: Line
  private readonly limits: Limits
  private readonly onEnd: (why: unknown) => void
  private readonly calls = new Map<number, Call>()
  private readonly up: Promise<ReadonlySet<Method>>
  private rise!: (methods: ReadonlySet<Method>) => void
  private fall!: (why: unknown) => void
  private readonly launchClock: ReturnType<typeof setTimeout>
  private idleClock: ReturnType<typeof setTimeout> | undefined
  private count = 0
  /** What it has shown so far. Each step is taken once: after 'up' whatever comes may have been made up by the plugin. */
  private stage: 'trying the cage' | 'loading' | 'up' | 'over' = 'trying the cage'
  private allowance = TALK.burst
  private allowedAt = performance.now()
  private readonly plugin: Tenant

  constructor(open: OpenLine, hosts: readonly string[], plugin: Tenant, limits: Limits, onEnd: (why: unknown) => void) {
    this.plugin = plugin
    this.limits = limits
    this.onEnd = onEnd
    this.up = new Promise((resolve, reject) => {
      this.rise = resolve
      this.fall = reject
    })
    // Whoever asks hears about it; with nobody asking there is nobody to tell.
    this.up.catch(() => {})
    this.launchClock = this.ring(limits.launch, 'the plugin did not start in time')
    this.line = open(hosts, (data) => this.hear(data))
    this.line.send({ type: 'probe', address: this.line.forbidden })
  }

  get over(): boolean {
    return this.stage === 'over'
  }

  /** Which of its functions the plugin really has. */
  methods(): Promise<ReadonlySet<Method>> {
    return this.up
  }

  /** Asks and waits. Rejects with what the plugin said went wrong, or with its death. */
  async ask({ method, args, extra, limit, onProgress }: Question, signal?: AbortSignal): Promise<unknown> {
    await this.up
    if (signal?.aborted) throw signal.reason
    if (this.over) throw new SourceError('unavailable', 'the plugin was stopped')
    const call = ++this.count
    clearTimeout(this.idleClock)
    return new Promise((resolve, reject) => {
      const hung = `${method} did not answer`
      let silence = this.ring(limit, hung)
      const whole = this.ring(Math.max(limit, this.limits.longest), hung)
      // The call stays on the books after being cancelled: a plugin that ignores it to the end is a plugin that hangs.
      const cancel = () => this.line.send({ type: 'cancel', call })
      signal?.addEventListener('abort', cancel, { once: true })
      this.calls.set(call, {
        resolve,
        reject,
        heard: (received, total) => {
          clearTimeout(silence)
          silence = this.ring(limit, hung)
          onProgress?.(received, total)
        },
        close: () => {
          clearTimeout(silence)
          clearTimeout(whole)
          signal?.removeEventListener('abort', cancel)
        },
      })
      this.line.send({ type: 'call', call, method, args, ...(extra && { extra }), patience: Math.round(limit * PATIENCE) })
    })
  }

  /** Ends it without blaming the plugin for anything. */
  stop(): void {
    this.finish(new SourceError('unavailable', 'the plugin was stopped'))
  }

  /** Ends it, and it was its fault. */
  private end(why: unknown): void {
    if (this.finish(why)) this.onEnd(why)
  }

  private finish(why: unknown): boolean {
    if (this.over) return false
    this.stage = 'over'
    clearTimeout(this.launchClock)
    clearTimeout(this.idleClock)
    this.line.kill()
    this.fall(why)
    for (const c of this.calls.values()) {
      c.close()
      c.reject(why)
    }
    this.calls.clear()
    return true
  }

  private hear(data: unknown): void {
    if (this.over) return
    const m = this.mayTalk() ? readMessage(data) : null
    if (!m) return this.end(new SourceError('broken', 'the plugin sent something that is not a message, or far too many'))
    switch (m.type) {
      case 'probed':
        if (this.stage === 'trying the cage') void this.judge(m)
        break
      case 'loaded':
        if (this.stage !== 'loading') break
        this.stage = 'up'
        clearTimeout(this.launchClock)
        this.rise(new Set(m.methods))
        this.rest()
        break
      case 'refused':
        if (this.stage === 'loading') this.end(new SourceError('broken', `its code did not start: ${m.detail}`))
        break
      case 'progress':
        this.calls.get(m.call)?.heard(m.received, m.total)
        break
      case 'answer':
        this.settle(m.call)?.resolve(m.value)
        break
      case 'failure':
        this.settle(m.call)?.reject(new SourceError(m.code, m.detail, { retryAfterMs: m.retryAfterMs, words: m.words }))
        break
    }
  }

  private async judge(probed: Extract<FromPlugin, { type: 'probed' }>): Promise<void> {
    this.stage = 'loading'
    const { code, settings } = this.plugin
    let held: boolean
    try {
      held = await holds(probed, this.line.forbidden)
    } catch (e) {
      this.finish(new SourceError('offline', 'there was no way to try the cage', { cause: e }))
      return
    }
    const intact = (await sha256(code)) === this.plugin.sha256
    if (this.over) return
    if (!held) this.end(new NoCage())
    else if (!intact) this.end(new SourceError('broken', 'its stored code is not what was approved'))
    else this.line.send({ type: 'load', code, settings })
  }

  private settle(call: number): Call | undefined {
    const c = this.calls.get(call)
    if (!c) return undefined
    c.close()
    this.calls.delete(call)
    this.rest()
    return c
  }

  /** A clock that ends it for not answering, unless it was everybody who slept. */
  private ring(ms: number, detail: string): ReturnType<typeof setTimeout> {
    const due = Date.now() + ms
    return setTimeout(() => (Date.now() - due > ASLEEP ? this.stop() : this.end(new SourceError('timeout', detail))), ms)
  }

  private rest(): void {
    clearTimeout(this.idleClock)
    if (this.calls.size === 0) this.idleClock = setTimeout(() => this.stop(), this.limits.idle)
  }

  private mayTalk(): boolean {
    const now = performance.now()
    this.allowance = Math.min(TALK.burst, this.allowance + ((now - this.allowedAt) * TALK.rate) / 1000) - 1
    this.allowedAt = now
    return this.allowance >= 0
  }
}
