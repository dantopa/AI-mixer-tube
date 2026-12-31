import { batch, computed, effect, signal, type ReadonlySignal } from '@preact/signals'
import { ANALYSIS_VERSION, type Analysis } from '../core/analysis/analyze.ts'
import { SAMPLE_RATE } from '../core/audio.ts'
import { pairKey, type Taste, type Wish } from '../core/mix/director.ts'
import { bestOrder, stepCost } from '../core/mix/order.ts'
import { compileSet, type CompiledSet, type SetSong } from '../core/mix/set.ts'
import type { Transition } from '../core/mix/transition.ts'
import { decode, UnplayableError } from '../platform/audio/decode.ts'
import { Output } from '../platform/audio/output.ts'
import { Drawer } from '../platform/storage/drawer.ts'
import type { FromDj, PlannedSet, ToDj } from '../platform/workers/dj.protocol.ts'
import type { FromEar, ToEar } from '../platform/workers/ear.protocol.ts'
import { CannotPlay, type Library, type Source, type Tune } from './library.ts'

/** How far the DJ is with a song. */
export type Hearing =
  | { state: 'queued' }
  /** Bringing it from wherever it is. */
  | { state: 'opening'; share: number }
  | { state: 'listening'; share: number; wave?: Uint8Array }
  | { state: 'ready'; analysis: Analysis }
  | { state: 'failed'; why: Failure; detail: string }

export type Failure =
  /** This browser cannot read the file. */
  | 'format'
  /** No steady pulse: nothing to hook on. */
  | 'no-beat'
  /** An hour-long set, not a song: in memory it would take more than a phone has. */
  | 'long'
  /** No source may put it on a deck; [detail] says why, in the person's words. */
  | 'refused'
  | 'error'

/** What is happening on the decks. */
export interface Now {
  /** The song that leads, and its place in the plan. */
  id: string | null
  index: number
  /** Seconds since it came in, and how long it stays. */
  second: number
  stays: number
  /** 0..1 while a change is under way: the next song is coming in. */
  mixing: number | null
  /** Seconds until the next change starts; null when none is planned. */
  nextIn: number | null
}

export interface PlannedChange {
  from: string
  to: string
  /** Set frames. */
  enters: number
  alone: number
}

const QUIET: Now = { id: null, index: 0, second: 0, stays: 0, mixing: null, nextIn: null }

/**
 * Seconds of finished sound kept ahead of the speaker. Enough for a slow phone to think a whole set over without a gap;
 * more with the page hidden or the screen locked, when the browser gives it less to live on.
 */
const AHEAD = { visible: 2, hidden: 10 }

/** Seconds. Four minutes take 85 MB while they are being opened; past this, a phone closes the page. */
const LONGEST = 20 * 60
/** For songs whose length nobody knows before opening them: as much as LONGEST takes in the heaviest usual format. */
const HEAVIEST = 220e6

/** A phone or a tablet: small battery, no fan. */
const HANDHELD = matchMedia('(pointer: coarse)').matches

class TooLong extends Error {}

/** What survives closing the page. */
interface Desk {
  tunes: string[]
  heardIn: [string, string][]
  autoOrder: boolean
  taste: Taste
  wishes: [string, Wish][]
}

/**
 * The booth: every decision of the person and everything the page shows goes through here. It keeps the desk (which songs,
 * in what order), has them listened to, hands the DJ what it asks for, and starts and stops the music.
 */
export class Booth {
  readonly songs = signal<Tune[]>([])
  readonly hearing = signal<ReadonlyMap<string, Hearing>>(new Map())
  readonly plan = signal<PlannedSet | null>(null)
  readonly playing = signal(false)
  readonly taste = signal<Taste>({ stay: 120 })
  readonly wishes = signal<ReadonlyMap<string, Wish>>(new Map())
  /** The DJ picks the order of what has not played yet, until the person moves something by hand. */
  readonly autoOrder = signal(true)
  /** The song the DJ is still waiting for, when the music had to stop for it. */
  readonly waitingFor = signal<string | null>(null)
  readonly now = signal<Now>(QUIET)
  /** Something the person should hear about, once: a source that did not answer, a file that could not be read. */
  readonly notice = signal<string | null>(null)
  /** Where the music was before jumping to listen to a change; null when there is nothing to go back to. */
  readonly cameFrom = signal<number | null>(null)

  /** The whole set with its curves, as the page draws it. */
  readonly set: ReadonlySignal<CompiledSet | null>
  readonly changes: ReadonlySignal<PlannedChange[]>
  /** The parts of [now] that change with the song and not with the clock, for whatever does not show the time. */
  readonly leading: ReadonlySignal<string | null>
  readonly leadingIndex: ReadonlySignal<number>
  readonly isMixing: ReadonlySignal<boolean>
  /** Songs at the top of the list that can no longer be moved: played, playing, or already being mixed in. */
  readonly settled: ReadonlySignal<number>

  readonly library: Library
  private readonly dj: Worker
  private readonly ear: Worker
  private output: Promise<Output> | null = null
  private speaker: Output | null = null
  private readonly analyses = new Drawer<Analysis>('analyses')
  private readonly desk = new Drawer<Desk>('desk')
  /** What the first song plays with until it has been heard whole. */
  private readonly sketches = new Map<string, Analysis>()
  /** The exact recording each song was heard in: another file of it may start elsewhere, and the beats would be off. */
  private readonly heardIn = new Map<string, string>()
  private job = 0
  private busy: { job: number; id: string; stop: AbortController; since: number } | null = null
  /** Decoding is what takes memory: one at a time. */
  private decoding: Promise<unknown> = Promise.resolve()
  private started = false
  /** The first song's sound, on its way to both threads at once: it plays while it is listened to. */
  private fresh: { id: string; left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> } | null = null
  private saving: ReturnType<typeof setTimeout> | undefined

  constructor(library: Library) {
    this.library = library
    this.dj = new Worker(new URL('../platform/workers/dj.worker.ts', import.meta.url), { type: 'module', name: 'dj' })
    this.ear = new Worker(new URL('../platform/workers/ear.worker.ts', import.meta.url), { type: 'module', name: 'ear' })
    this.dj.onmessage = ({ data }: MessageEvent<FromDj>) => this.fromDj(data)
    this.ear.onmessage = ({ data }: MessageEvent<FromEar>) => this.fromEar(data)

    this.set = computed(() => {
      const plan = this.plan.value
      if (!plan) return null
      const songs: SetSong[] = []
      for (const id of plan.songs) {
        const analysis = this.analysisOf(id) ?? this.sketches.get(id)
        if (!analysis) return null
        songs.push({ id, analysis })
      }
      return compileSet(songs, plan.transitions)
    })
    this.changes = computed(() => {
      const plan = this.plan.value
      return (plan?.transitions ?? []).map((_, i) => ({ from: plan!.songs[i], to: plan!.songs[i + 1], enters: plan!.spans[i + 1].enters, alone: plan!.spans[i + 1].alone }))
    })
    this.leading = computed(() => this.now.value.id)
    this.leadingIndex = computed(() => this.now.value.index)
    this.isMixing = computed(() => this.now.value.mixing !== null)
    this.settled = computed(() => {
      const { id, index, mixing, nextIn } = this.now.value
      if (!id || !this.started) return 0
      const underWay = mixing !== null || (nextIn !== null && nextIn < 2)
      const last = underWay ? (this.plan.value?.songs[index + 1] ?? id) : id
      return this.songs.value.findIndex((s) => s.id === last) + 1
    })
    // A song that cannot be mixed must not hold up the ones after it.
    const order = computed(() => this.songs.value.filter((s) => this.hearing.value.get(s.id)?.state !== 'failed').map((s) => s.id))
    let sent = ''
    effect(() => {
      const ids = order.value
      if (sent === ids.join('\n')) return
      sent = ids.join('\n')
      this.tell({ type: 'order', ids })
    })
    effect(() => this.tell({ type: 'taste', taste: this.taste.value }))
    effect(() => {
      this.keep({ tunes: this.songs.value.map((s) => s.id), autoOrder: this.autoOrder.value, taste: this.taste.value, wishes: [...this.wishes.value] })
    })
    library.onChange(() => (this.songs.value = this.songs.value.map((s) => library.tune(s.id) ?? s)))
    setInterval(() => this.look(), 125)
    // What failed for lack of a connection deserves another try when there is one.
    addEventListener('online', () => this.retry())
    const cushion = () => this.tell({ type: 'ahead', seconds: document.hidden ? AHEAD.hidden : AHEAD.visible })
    document.addEventListener('visibilitychange', cushion)
    cushion()
  }

  /** Puts back what was on the desk the last time. */
  async restore(): Promise<void> {
    const desk = await this.desk.get('set')
    if (!desk || this.songs.value.length > 0) return
    for (const [id, audio] of desk.heardIn) this.heardIn.set(id, audio)
    batch(() => {
      this.taste.value = desk.taste
      for (const [key, wish] of desk.wishes) this.wish(...(key.split('>') as [string, string]), wish)
      this.add(desk.tunes.map((id) => this.library.tune(id)).filter((t) => t !== undefined))
      this.autoOrder.value = desk.autoOrder
    })
  }

  // ---- the desk -------------------------------------------------------------------------------------------------------

  add(tunes: Tune[]): void {
    const known = new Set(this.songs.value.map((s) => s.id))
    const fresh = tunes.filter((s) => !known.has(s.id) && known.add(s.id))
    if (fresh.length === 0) return
    batch(() => {
      this.songs.value = [...this.songs.value, ...fresh]
      this.hear(fresh.map((s) => [s.id, { state: 'queued' }]))
    })
    void this.listen()
  }

  canMove(id: string): boolean {
    return this.songs.value.findIndex((s) => s.id === id) >= this.settled.value
  }

  remove(id: string): void {
    if (!this.canMove(id)) return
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
    if (from < first || from === to) return
    const [song] = list.splice(from, 1)
    list.splice(Math.min(Math.max(first, to), list.length), 0, song)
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
    const ready = songs.slice(first).filter((s) => this.analysisOf(s.id))
    const rest = songs.slice(first).filter((s) => !this.analysisOf(s.id))
    const last = fixed.findLast((s) => this.analysisOf(s.id))
    const chain = last ? [last, ...ready] : ready
    const order = bestOrder(chain.length, (a, b) => stepCost(this.analysisOf(chain[a].id)!, this.analysisOf(chain[b].id)!), last ? 0 : undefined)
    const sorted = order.map((i) => chain[i]).filter((s) => s !== last)
    const list = [...fixed, ...sorted, ...rest]
    batch(() => {
      this.autoOrder.value = true
      if (list.some((s, i) => s !== songs[i])) this.songs.value = list
    })
  }

  /** An empty desk. */
  async clear(): Promise<void> {
    await this.pause()
    this.busy?.stop.abort()
    this.started = false
    batch(() => {
      this.songs.value = []
      this.hearing.value = new Map()
      this.wishes.value = new Map()
      this.autoOrder.value = true
      this.cameFrom.value = null
      this.now.value = QUIET
    })
    this.seek(0)
  }

  // ---- the music ------------------------------------------------------------------------------------------------------

  /** Must be called from a tap the first time: browsers only let sound out after one. */
  async play(): Promise<void> {
    // Some permissions end with the visit, and only a tap can bring them back: this is one.
    for (const s of this.asleep()) await this.wake(s.id).catch(() => {})
    if (!this.output) {
      const line = new MessageChannel()
      this.output = Output.open(line.port2)
      this.tell({ type: 'speaker', port: line.port1 }, [line.port1])
    }
    let speaker: Output
    try {
      speaker = this.speaker = await this.output
    } catch (e) {
      console.error('[booth]', e)
      this.output = null
      this.notice.value = 'Este navegador no me dejó sacar sonido. Probá de nuevo'
      return
    }
    speaker.onStateChange(() => {
      // A call came in, or another app took the sound: show it stopped, so that one tap brings it back.
      if (speaker.state !== 'running' && this.playing.value) this.playing.value = false
    })
    if (this.atTheEnd()) this.seek(0)
    await speaker.run(true)
    this.started = true
    this.playing.value = true
  }

  async pause(): Promise<void> {
    this.playing.value = false
    await this.speaker?.run(false)
  }

  /** Sources that hold songs of the set and need the person's permission again. */
  asleep(): Source[] {
    const { library } = this
    return library.sources().filter((s) => s.enabled && s.state === 'expired' && this.songs.value.some((t) => t.offers.some((o) => o.source === s.id)))
  }

  /** Asks for that permission, and tries again what failed for lack of it. Call it from a tap. */
  async wake(source: string): Promise<void> {
    await this.library.connect(source)
    this.retry()
  }

  /** Another try for the songs that could not be opened: one of them, or all. */
  retry(id?: string): void {
    const again = this.songs.value.filter((s) => {
      const h = this.hearing.value.get(s.id)
      return (id === undefined || s.id === id) && h?.state === 'failed' && (h.why === 'refused' || h.why === 'error')
    })
    if (again.length === 0) return
    this.hear(again.map((s) => [s.id, { state: 'queued' }]))
    void this.listen()
  }

  /** To a frame of the set. */
  seek(frame: number): void {
    this.tell({ type: 'seek', frame: Math.max(0, frame) })
  }

  /** Jumps to a few seconds before a change, to hear it coming, and remembers where the music was. */
  hearChange(change: { enters: number }, before = 5): void {
    this.leave()
    this.seek(change.enters - before * SAMPLE_RATE)
  }

  /** Remembers where the music was, the first time it is taken somewhere else. */
  private leave(): void {
    if (this.cameFrom.value === null && this.started) this.cameFrom.value = this.heard()
  }

  goBack(): void {
    if (this.cameFrom.value !== null) this.seek(this.cameFrom.value)
    this.cameFrom.value = null
  }

  /** To the start of a song. */
  jumpTo(id: string): void {
    const plan = this.plan.value
    const i = plan?.songs.indexOf(id) ?? -1
    if (i < 0) return
    this.cameFrom.value = null
    this.seek(i === 0 ? 0 : plan!.spans[i].alone)
  }

  /** On to the next song at the first good moment. */
  mixNow(): void {
    this.tell({ type: 'mix-now' })
  }

  setVolume(v: number): void {
    this.speaker?.setVolume(v)
  }

  /** Set frame being heard, for whatever is drawn on every frame. */
  heard(): number {
    return this.speaker?.heard() ?? this.asked
  }

  /** Times the sound has run dry since the start. */
  get dry(): number {
    return this.speaker?.dry ?? 0
  }

  // ---- how it mixes ---------------------------------------------------------------------------------------------------

  /**
   * The person's word on the change between two songs; null leaves it to the DJ again. With [hear] it is played at once,
   * from that many seconds before the change.
   */
  wish(from: string, to: string, wish: Wish | null, hear?: number): void {
    const next = new Map(this.wishes.value)
    if (wish) next.set(pairKey(from, to), wish)
    else next.delete(pairKey(from, to))
    this.wishes.value = next
    if (hear !== undefined) this.leave()
    this.tell({ type: 'wish', from, to, wish, hear })
  }

  /** Keeps the sound of some songs at hand while the person tries things with them; call it with none when they are done. */
  hold(ids: string[]): void {
    this.tell({ type: 'hold', ids })
  }

  /** Other ideas of the DJ for that change, best first. */
  others(from: string, to: string): Promise<Transition[]> {
    return new Promise((resolve) => {
      this.asking = { key: pairKey(from, to), resolve }
      this.tell({ type: 'others', from, to })
    })
  }

  wishFor(from: string, to: string): Wish | undefined {
    return this.wishes.value.get(pairKey(from, to))
  }

  analysisOf(id: string): Analysis | null {
    const h = this.hearing.value.get(id)
    return h?.state === 'ready' ? h.analysis : null
  }

  /** What a song is playing with until it has been heard whole. */
  sketchOf(id: string): Analysis | null {
    return this.sketches.get(id) ?? null
  }

  /** Something to draw a song with, from the first second. */
  waveOf(id: string): Uint8Array | null {
    const h = this.hearing.value.get(id)
    return h?.state === 'ready' ? h.analysis.wave : h?.state === 'listening' ? (h.wave ?? null) : null
  }

  // ---- behind the desk ------------------------------------------------------------------------------------------------

  private asked = 0
  private asking: { key: string; resolve: (t: Transition[]) => void } | null = null

  private tell(m: ToDj, transfer: Transferable[] = []): void {
    if (m.type === 'seek') this.asked = m.frame
    this.dj.postMessage(m, transfer)
  }

  private hear(entries: [string, Hearing][]): void {
    this.hearing.value = new Map([...this.hearing.value, ...entries])
  }

  private fromDj(m: FromDj): void {
    switch (m.type) {
      case 'planned':
        if (m.plan.jumped !== undefined) this.asked = m.plan.jumped
        this.plan.value = m.plan
        break
      case 'others':
        if (this.asking?.key === pairKey(m.from, m.to)) this.asking.resolve(m.transitions)
        break
      case 'needs':
        for (const id of m.ids) void this.deliver(id)
        break
      case 'waiting':
        this.waitingFor.value = m.id
        break
      case 'error':
        console.error('[dj]', m.message)
        break
    }
  }

  /** Hands the DJ the sound of a song: the very recording it was heard in. */
  private async deliver(id: string): Promise<void> {
    if (this.fresh?.id === id) {
      const { left, right } = this.fresh
      this.fresh = null
      return this.tell({ type: 'sound', id, left, right }, [left.buffer, right.buffer])
    }
    try {
      const before = this.heardIn.get(id)
      const { left, right, audio } = await this.open(id, new AbortController().signal)
      if (before && audio !== before && this.analysisOf(id)) {
        // That file is gone and this is another one: what is known about the beats does not hold for it.
        this.tell({ type: 'no-sound', id })
        this.hear([[id, { state: 'queued' }]])
        void this.listen()
        return
      }
      this.tell({ type: 'sound', id, left, right }, [left.buffer, right.buffer])
    } catch (e) {
      this.tell({ type: 'no-sound', id })
      this.hear([[id, failure(e)]])
    }
  }

  /** The sound of a song, from the very recording it was heard in. */
  sound(id: string, signal: AbortSignal): Promise<{ left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> }> {
    return this.open(id, signal)
  }

  private async open(id: string, signal: AbortSignal, onProgress?: (share: number) => void) {
    const { library } = this
    if ((library.tune(id)?.seconds ?? 0) > LONGEST) throw new TooLong()
    const known = this.heardIn.get(id)
    const i = this.songs.value.findIndex((s) => s.id === id)
    const neighbours = [this.songs.value[i - 1], this.songs.value[i + 1]].flatMap((s) => (s ? [s.id] : []))
    const request = { neighbours, signal, onProgress }
    const sealed = await library.openForDeck(id, { ...request, audio: known }).catch((e: unknown) => {
      if (known === undefined || signal.aborted) throw e
      return library.openForDeck(id, request)
    })
    if (sealed.notice) this.notice.value = sealed.notice
    this.heardIn.set(id, sealed.audio)
    const turn = this.decoding.then(() => {
      signal.throwIfAborted()
      const bytes = library.unseal(sealed)
      if (bytes.byteLength > HEAVIEST) throw new TooLong()
      return decode(bytes)
    })
    this.decoding = turn.catch(() => {})
    return { ...(await turn), audio: sealed.audio }
  }

  /** Has the most urgent song listened to: what plays next comes first, whatever the order they arrived in. */
  private async listen(): Promise<void> {
    if (this.busy) return
    const songs = this.songs.value
    const pending = (s: Tune) => this.hearing.value.get(s.id)?.state === 'queued'
    const from = Math.max(0, songs.findIndex((s) => s.id === this.now.value.id))
    const next = songs.slice(from).find(pending) ?? songs.find(pending)
    if (!next) return
    const { id } = next
    const busy = (this.busy = { job: ++this.job, id, stop: new AbortController(), since: performance.now() })
    const { signal } = busy.stop
    this.hear([[id, { state: 'opening', share: 0 }]])
    try {
      const before = this.heardIn.get(id)
      if (before && (await this.recall(id, before))) return this.done(busy.job)
      const { left, right, audio } = await this.open(id, signal, (share) => {
        if (!signal.aborted) this.hear([[id, { state: 'opening', share }]])
      })
      signal.throwIfAborted()
      if (await this.recall(id, audio)) return this.done(busy.job)
      this.hear([[id, { state: 'listening', share: 0 }]])
      this.fresh = !this.started && this.songs.value[0]?.id === id ? { id, left: left.slice(), right: right.slice() } : null
      this.ear.postMessage({ type: 'listen', job: busy.job, left, right } satisfies ToEar, [left.buffer, right.buffer])
    } catch (e) {
      if (!signal.aborted) this.hear([[id, failure(e)]])
      this.done(busy.job)
    }
  }

  /** Whether that exact recording had been heard on another day. */
  private async recall(id: string, audio: string): Promise<boolean> {
    const known = await this.analyses.get(audio)
    if (known?.version !== ANALYSIS_VERSION || !this.songs.value.some((s) => s.id === id)) return false
    this.learn(id, known)
    return true
  }

  private done(job: number): void {
    const { busy } = this
    if (busy?.job !== job) return
    this.busy = null
    const spent = performance.now() - busy.since
    // Listening is what warms a phone up. With music on and the next songs known there is no hurry: it works half the time.
    if (HANDHELD && this.playing.value && this.readyAhead() >= 3) setTimeout(() => void this.listen(), Math.min(30_000, spent))
    else void this.listen()
  }

  /** Songs from the one that leads on that are ready to be mixed. */
  private readyAhead(): number {
    const { plan, leadingIndex } = this
    return (plan.value?.songs.length ?? 0) - leadingIndex.value
  }

  private fromEar(m: FromEar): void {
    const id = this.busy?.job === m.job ? this.busy.id : null
    const onDesk = id !== null && this.songs.value.some((s) => s.id === id)
    const known = id ? this.hearing.value.get(id) : undefined
    const wave = known?.state === 'listening' ? known.wave : undefined
    if (id && onDesk) {
      switch (m.type) {
        case 'sketch':
          if (this.songs.value[0].id === id) {
            this.sketches.set(id, m.analysis)
            this.tell({ type: 'learn', id, analysis: m.analysis })
          }
          break
        case 'wave':
          this.hear([[id, { state: 'listening', share: 0.05, wave: m.wave }]])
          break
        case 'progress':
          this.hear([[id, { state: 'listening', share: m.step === 'listening' ? 0.05 + m.share * 0.1 : m.step === 'beats' ? 0.15 + 0.8 * m.share : 0.97, wave }]])
          break
        case 'heard':
          this.fresh = null
          void this.analyses.put(this.heardIn.get(id)!, m.analysis)
          this.learn(id, m.analysis)
          break
        case 'failed':
          this.hear([[id, { state: 'failed', why: m.reason, detail: m.message }]])
          break
      }
    }
    if (m.type === 'heard' || m.type === 'failed') this.done(m.job)
  }

  private learn(id: string, analysis: Analysis): void {
    this.tell({ type: 'learn', id, analysis })
    this.hear([[id, { state: 'ready', analysis }]])
    const { bpm } = analysis.grid
    this.library.heard(id, { bpm, key: analysis.key && analysis.key.confidence > 0.3 ? { tonic: analysis.key.tonic, minor: analysis.key.minor } : undefined })
    if (this.autoOrder.value) this.arrange()
  }

  private keep(part: Omit<Desk, 'heardIn'>): void {
    clearTimeout(this.saving)
    this.saving = setTimeout(() => void this.desk.put('set', { ...part, heardIn: part.tunes.flatMap((id) => (this.heardIn.has(id) ? [[id, this.heardIn.get(id)!] as [string, string]] : [])) }), 400)
  }

  private atTheEnd(): boolean {
    const plan = this.plan.value
    return plan !== null && plan.length > 0 && this.heard() >= plan.length - 0.05 * SAMPLE_RATE
  }

  /** Where we are, a few times a second: for everything written in words and numbers. */
  private look(): void {
    const plan = this.plan.value
    if (!plan || plan.spans.length === 0) {
      if (this.now.value !== QUIET) this.now.value = QUIET
      return
    }
    const at = this.heard()
    let index = 0
    for (let i = 0; i < plan.spans.length; i++) if (plan.spans[i].alone <= at) index = i
    const span = plan.spans[index]
    const next = plan.spans[index + 1]
    const mixing = next && at >= next.enters && at < next.alone ? (at - next.enters) / (next.alone - next.enters) : null
    const now: Now = {
      id: plan.songs[index],
      index,
      second: Math.max(0, at - span.enters) / SAMPLE_RATE,
      stays: (span.ends - span.enters) / SAMPLE_RATE,
      mixing,
      nextIn: next && mixing === null ? Math.max(0, next.enters - at) / SAMPLE_RATE : null,
    }
    const before = this.now.value
    if (Object.entries(now).some(([k, v]) => before[k as keyof Now] !== v)) this.now.value = now
    const more = this.songs.value.some((s) => ['queued', 'opening', 'listening'].includes(this.hearing.value.get(s.id)?.state ?? ''))
    if (this.playing.value && !next && !more && this.atTheEnd()) void this.pause()
  }
}

function failure(e: unknown): Hearing {
  if (e instanceof UnplayableError) return { state: 'failed', why: 'format', detail: '' }
  if (e instanceof TooLong) return { state: 'failed', why: 'long', detail: '' }
  if (e instanceof CannotPlay) return { state: 'failed', why: 'refused', detail: e.message }
  return { state: 'failed', why: 'error', detail: e instanceof Error ? e.message : String(e) }
}
