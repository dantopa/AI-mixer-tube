import { batch, computed, effect, signal, type ReadonlySignal } from '@preact/signals'
import { ANALYSIS_VERSION, type Analysis } from '../core/analysis/analyze.ts'
import { SAMPLE_RATE } from '../core/audio.ts'
import type { Taste, Wish } from '../core/mix/director.ts'
import { bestOrder, stepCost } from '../core/mix/order.ts'
import type { Style } from '../core/mix/transition.ts'
import { decode, UnplayableError } from '../platform/audio/decode.ts'
import { Output } from '../platform/audio/output.ts'
import { Drawer } from '../platform/storage/drawer.ts'
import type { FromDj, PlannedSet, ToDj } from '../platform/workers/dj.protocol.ts'
import type { FromEar, ToEar } from '../platform/workers/ear.protocol.ts'

/** A song on the desk. */
export interface Song {
  id: string
  title: string
  artist: string
  cover?: string
  /** Whom to credit, when the licence asks for it. */
  credit?: string
}

export type Hearing =
  | { state: 'queued' }
  | { state: 'opening' }
  | { state: 'listening'; share: number }
  | { state: 'ready'; analysis: Analysis }
  | { state: 'failed'; why: 'unplayable' | 'no-beat' | 'lost' | 'error'; detail: string }

/** Where the encoded bytes of a song come from. The booth does not know or care. */
export interface Shelf {
  bytes(id: string, signal: AbortSignal): Promise<ArrayBuffer>
}

/** What is happening on the decks. */
export interface Now {
  /** Index of the song that leads, and the second of it being heard. */
  song: number
  second: number
  /** The change under way: which one, and how far (0..1). */
  mixing: { index: number; share: number } | null
  /** Seconds until the next change starts; null when none is planned. */
  nextIn: number | null
}

const QUIET: Now = { song: 0, second: 0, mixing: null, nextIn: null }

/** Seconds of finished sound kept ahead of the speaker: with the page in view, and with it hidden or locked. */
const AHEAD = { visible: 0.35, hidden: 3 }

/**
 * The booth: every decision of the person and everything the page shows goes through here. It keeps the desk (which songs,
 * in what order), has them listened to, hands the DJ what it asks for, and starts and stops the music.
 */
export class Booth {
  readonly songs = signal<Song[]>([])
  readonly hearing = signal<ReadonlyMap<string, Hearing>>(new Map())
  readonly plan = signal<PlannedSet | null>(null)
  readonly playing = signal(false)
  readonly taste = signal<Taste>({ stay: 120 })
  /** The DJ picks the order of what has not played yet, until the person moves something by hand. */
  readonly autoOrder = signal(true)
  /** The song the DJ is still waiting for, when the music had to stop for it. */
  readonly waitingFor = signal<string | null>(null)
  readonly now = signal<Now>(QUIET)
  readonly trouble = signal<string | null>(null)

  /** Songs that can no longer be moved: played, playing, or already being mixed in. */
  readonly settled: ReadonlySignal<number>

  private readonly shelf: Shelf
  private readonly dj: Worker
  private readonly ear: Worker
  private output: Promise<Output> | null = null
  private speaker: Output | null = null
  private readonly analyses = new Drawer<Analysis>('analyses')
  private job = 0
  private busy: { job: number; id: string; stop: AbortController } | null = null
  /** Decoding is what takes memory: one at a time. */
  private decoding: Promise<unknown> = Promise.resolve()
  private started = false

  constructor(shelf: Shelf) {
    this.shelf = shelf
    this.dj = new Worker(new URL('../platform/workers/dj.worker.ts', import.meta.url), { type: 'module', name: 'dj' })
    this.ear = new Worker(new URL('../platform/workers/ear.worker.ts', import.meta.url), { type: 'module', name: 'ear' })
    this.dj.onmessage = ({ data }: MessageEvent<FromDj>) => this.fromDj(data)
    this.ear.onmessage = ({ data }: MessageEvent<FromEar>) => this.fromEar(data)
    this.settled = computed(() => (this.started || this.playing.value ? Math.max(this.now.value.song, this.now.value.mixing?.index ?? -1) + 1 + (this.now.value.nextIn !== null && this.now.value.nextIn < 3 ? 1 : 0) : 0))
    effect(() => this.tell({ type: 'order', ids: this.songs.value.map((s) => s.id) }))
    effect(() => this.tell({ type: 'taste', taste: this.taste.value }))
    setInterval(() => this.look(), 125)
    document.addEventListener('visibilitychange', () => this.tell({ type: 'ahead', seconds: document.hidden ? AHEAD.hidden : AHEAD.visible }))
  }

  // ---- the desk -------------------------------------------------------------------------------------------------------

  add(songs: Song[]): void {
    const known = new Set(this.songs.value.map((s) => s.id))
    const fresh = songs.filter((s) => !known.has(s.id) && known.add(s.id))
    if (fresh.length === 0) return
    batch(() => {
      this.songs.value = [...this.songs.value, ...fresh]
      this.hear(fresh.map((s) => [s.id, { state: 'queued' }]))
    })
    void this.listen()
  }

  remove(id: string): void {
    const i = this.songs.value.findIndex((s) => s.id === id)
    if (i < 0 || i < this.settled.value) return
    if (this.busy?.id === id) this.busy.stop.abort()
    batch(() => {
      this.songs.value = this.songs.value.filter((s) => s.id !== id)
      const next = new Map(this.hearing.value)
      next.delete(id)
      this.hearing.value = next
    })
  }

  /** Moves a song by hand; from then on the order is the person's. */
  move(id: string, to: number): void {
    const list = [...this.songs.value]
    const from = list.findIndex((s) => s.id === id)
    const first = this.settled.value
    if (from < first || to < first || from === to) return
    const [song] = list.splice(from, 1)
    list.splice(Math.min(to, list.length), 0, song)
    batch(() => {
      this.autoOrder.value = false
      this.songs.value = list
    })
  }

  /** The DJ's own order for everything that has not played. Songs it has not heard yet wait at the end. */
  arrange(): void {
    const first = this.settled.value
    const songs = this.songs.value
    const fixed = songs.slice(0, first)
    const analysis = (s: Song) => {
      const h = this.hearing.value.get(s.id)
      return h?.state === 'ready' ? h.analysis : null
    }
    const ready = songs.slice(first).filter((s) => analysis(s))
    const rest = songs.slice(first).filter((s) => !analysis(s))
    const last = fixed.at(-1)
    const chain = last && analysis(last) ? [last, ...ready] : ready
    const order = bestOrder(chain.length, (a, b) => stepCost(analysis(chain[a])!, analysis(chain[b])!), chain.length > ready.length ? 0 : undefined)
    const sorted = order.map((i) => chain[i]).filter((s) => s !== last)
    const list = [...fixed, ...sorted, ...rest]
    batch(() => {
      this.autoOrder.value = true
      if (list.some((s, i) => s !== songs[i])) this.songs.value = list
    })
  }

  // ---- the music ------------------------------------------------------------------------------------------------------

  /** Must be called from a tap the first time: browsers only let sound out after one. */
  async play(): Promise<void> {
    if (!this.output) {
      const line = new MessageChannel()
      this.output = Output.open(line.port2)
      this.tell({ type: 'speaker', port: line.port1 }, [line.port1])
    }
    const speaker = (this.speaker = await this.output)
    speaker.onStateChange(() => {
      // A call came in, or another app took the sound: show it stopped, so that one tap brings it back.
      if (speaker.state !== 'running' && this.playing.value) this.playing.value = false
    })
    await speaker.run(true)
    this.started = true
    this.playing.value = true
  }

  async pause(): Promise<void> {
    this.playing.value = false
    await this.speaker?.run(false)
  }

  seek(frame: number): void {
    this.tell({ type: 'seek', frame: Math.max(0, frame) })
  }

  /** To a few seconds before change [index], to hear it coming. */
  hearChange(index: number, before = 6): void {
    const span = this.plan.value?.spans[index + 1]
    if (span) this.seek(span.enters - before * SAMPLE_RATE)
  }

  /** To the start of song [index]. */
  jumpTo(index: number): void {
    const span = this.plan.value?.spans[index]
    if (span) this.seek(index === 0 ? 0 : span.alone)
  }

  /** To the next song, now: at the first good moment. */
  mixNow(): void {
    this.tell({ type: 'mix-now' })
  }

  setVolume(v: number): void {
    this.speaker?.setVolume(v)
  }

  /** Set frame being heard, for whatever is drawn on every frame. */
  heard(): number {
    return this.speaker?.heard() ?? 0
  }

  // ---- how it mixes ---------------------------------------------------------------------------------------------------

  setStay(stay: number): void {
    this.taste.value = { ...this.taste.value, stay }
  }

  setStyle(style: Style | undefined): void {
    this.taste.value = { ...this.taste.value, style }
  }

  /** The person's word on the change between two songs; null leaves it to the DJ again. */
  wish(from: string, to: string, wish: Wish | null): void {
    this.tell({ type: 'wish', from, to, wish })
  }

  analysisOf(id: string): Analysis | null {
    const h = this.hearing.value.get(id)
    return h?.state === 'ready' ? h.analysis : null
  }

  // ---- behind the desk ------------------------------------------------------------------------------------------------

  private tell(m: ToDj, transfer: Transferable[] = []): void {
    this.dj.postMessage(m, transfer)
  }

  private hear(entries: [string, Hearing][]): void {
    this.hearing.value = new Map([...this.hearing.value, ...entries])
  }

  private fromDj(m: FromDj): void {
    switch (m.type) {
      case 'planned':
        this.plan.value = m.plan
        break
      case 'needs':
        for (const id of m.ids) void this.deliver(id)
        break
      case 'waiting':
        this.waitingFor.value = m.id
        break
      case 'error':
        console.error('[dj]', m.message)
        this.trouble.value = m.message.split('\n')[0]
        break
    }
  }

  private async deliver(id: string): Promise<void> {
    try {
      const { left, right } = await this.open(id, new AbortController().signal)
      this.tell({ type: 'sound', id, left, right }, [left.buffer, right.buffer])
    } catch (e) {
      this.tell({ type: 'no-sound', id })
      this.hear([[id, { state: 'failed', why: e instanceof UnplayableError ? 'unplayable' : 'lost', detail: String(e) }]])
    }
  }

  private open(id: string, signal: AbortSignal) {
    const turn = this.decoding.then(async () => {
      const bytes = await this.shelf.bytes(id, signal)
      signal.throwIfAborted()
      return decode(bytes)
    })
    this.decoding = turn.catch(() => {})
    return turn
  }

  /** Has the most urgent song listened to: what plays next comes first, whatever the order they arrived in. */
  private async listen(): Promise<void> {
    if (this.busy) return
    const { value: songs } = this.songs
    const pending = (s: Song) => this.hearing.value.get(s.id)?.state === 'queued'
    const from = this.now.value.song
    const next = songs.slice(from).find(pending) ?? songs.find(pending)
    if (!next) return
    const busy = (this.busy = { job: ++this.job, id: next.id, stop: new AbortController() })
    this.hear([[next.id, { state: 'opening' }]])
    try {
      const known = await this.analyses.get(next.id)
      if (known?.version === ANALYSIS_VERSION) {
        this.learn(next.id, known)
        this.done(busy.job)
        return
      }
      const { left, right } = await this.open(next.id, busy.stop.signal)
      if (busy.stop.signal.aborted) throw busy.stop.signal.reason
      this.hear([[next.id, { state: 'listening', share: 0 }]])
      this.ear.postMessage({ type: 'listen', job: busy.job, left, right } satisfies ToEar, [left.buffer, right.buffer])
    } catch (e) {
      if (!busy.stop.signal.aborted) this.hear([[next.id, { state: 'failed', why: e instanceof UnplayableError ? 'unplayable' : 'lost', detail: String(e) }]])
      this.done(busy.job)
    }
  }

  private done(job: number): void {
    if (this.busy?.job !== job) return
    this.busy = null
    void this.listen()
  }

  private fromEar(m: FromEar): void {
    const id = this.busy?.job === m.job ? this.busy.id : null
    const onDesk = id !== null && this.songs.value.some((s) => s.id === id)
    switch (m.type) {
      case 'sketch':
        if (id && onDesk && this.songs.value[0]?.id === id) this.tell({ type: 'learn', id, analysis: m.analysis })
        break
      case 'progress': {
        const share = m.step === 'listening' ? m.share * 0.15 : m.step === 'beats' ? 0.15 + 0.8 * m.share : 0.97
        if (id && onDesk) this.hear([[id, { state: 'listening', share }]])
        break
      }
      case 'heard':
        if (id && onDesk) {
          void this.analyses.put(id, m.analysis)
          this.learn(id, m.analysis)
        }
        this.done(m.job)
        break
      case 'failed':
        if (id && onDesk) this.hear([[id, { state: 'failed', why: m.reason, detail: m.message }]])
        this.done(m.job)
        break
    }
  }

  private learn(id: string, analysis: Analysis): void {
    this.tell({ type: 'learn', id, analysis })
    this.hear([[id, { state: 'ready', analysis }]])
    if (this.autoOrder.value) this.arrange()
  }

  /** Where we are, a few times a second: for everything written in words and numbers. */
  private look(): void {
    const plan = this.plan.value
    if (!plan || plan.spans.length === 0) {
      if (this.now.value !== QUIET) this.now.value = QUIET
      return
    }
    const at = this.heard()
    let song = 0
    for (let i = 0; i < plan.spans.length; i++) if (plan.spans[i].alone <= at) song = i
    const next = plan.spans[song + 1]
    const mixing = next && at >= next.enters && at < next.alone ? { index: song, share: (at - next.enters) / (next.alone - next.enters) } : null
    this.now.value = {
      song,
      second: (at - plan.spans[song].enters) / SAMPLE_RATE,
      mixing,
      nextIn: next && !mixing ? (next.enters - at) / SAMPLE_RATE : null,
    }
  }
}
