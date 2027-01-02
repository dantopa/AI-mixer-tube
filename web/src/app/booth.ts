import { batch, computed, effect, signal, type ReadonlySignal } from '@preact/signals'
import { ANALYSIS_VERSION, beatless, type Analysis, type Glimpse } from '../core/analysis/analyze.ts'
import { SAMPLE_RATE } from '../core/audio.ts'
import { pairKey, type Taste, type Wish } from '../core/mix/director.ts'
import { sameChange } from '../core/mix/edit.ts'
import { bestOrder, misfit, stepCost } from '../core/mix/order.ts'
import { compileSet, type CompiledSet, type SetSong } from '../core/mix/set.ts'
import type { Transition } from '../core/mix/transition.ts'
import { STYLES } from '../core/mix/transition.ts'
import { decode, UnplayableError } from '../platform/audio/decode.ts'
import { Output } from '../platform/audio/output.ts'
import { Drawer } from '../platform/storage/drawer.ts'
import type { FromDj, PlannedSet, ToDj } from '../platform/workers/dj.protocol.ts'
import type { FromEar, ToEar } from '../platform/workers/ear.protocol.ts'
import { CannotPlay, type DeckAudio, type Library, type Source, type Tune } from './library.ts'
import { Diary } from './diary.ts'
import { Radio } from './radio.ts'

/** How far the DJ is with a song. */
export type Hearing =
  | { state: 'queued' }
  /** Bringing it from wherever it is. */
  | { state: 'opening'; share: number }
  | { state: 'listening'; share: number; wave?: Uint8Array<ArrayBuffer>; glimpse?: Glimpse }
  | { state: 'ready'; analysis: Analysis }
  /** [stays]: it has played, or is playing, so it keeps its place in the set. Without it, everything after it would move. */
  | { state: 'failed'; why: Failure; detail: string; stays?: boolean }

export type Failure =
  /** This browser cannot read the file. */
  | 'format'
  /** No steady pulse: nothing to hook on. */
  | 'no-beat'
  /** An hour-long set, not a song: in memory it would take more than a phone has. */
  | 'long'
  /** Its file is no longer the one that was heard, and it has already played: only the person can say what to do. */
  | 'changed'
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
  /** Place in the plan of the last song that can no longer be touched: it is already in the mix, or about to be. */
  fixed: number
}

export interface PlannedChange {
  from: string
  to: string
  /** Set frames. */
  enters: number
  alone: number
}

/** Songs to put in order up to which every pair is tried, and not just compared. */
const FEW = 6

const QUIET: Now = { id: null, index: 0, second: 0, stays: 0, mixing: null, nextIn: null, fixed: 0 }

/**
 * Seconds of finished sound kept ahead of the speaker. Enough for a slow phone to think a whole set over without a gap;
 * more with the page hidden or the screen locked, when the browser gives it less to live on.
 */
const AHEAD = { visible: 2, hidden: 10 }

/** Seconds past what is already mixed in which nothing is touched any more. The DJ keeps 1.5 of them for itself. */
const TOO_LATE = 2

/** Seconds. Four minutes take 85 MB while they are being opened; past this, a phone closes the page. */
const LONGEST = 20 * 60
/** For songs whose length nobody knows before opening them: as much as LONGEST takes in the heaviest usual format. */
const HEAVIEST = 220e6

/** Milliseconds the ear stays around with nothing to do. */
const EAR_WAITS = 5000

/** A phone or a tablet: small battery, no fan. */
const HANDHELD = matchMedia('(pointer: coarse)').matches

/**
 * Songs after the one playing that are brought from outside and listened to. The rest of a long list waits its turn: it may
 * be hours until it plays, and each one costs data, battery and heat.
 */
const REACH = HANDHELD ? 8 : 24

class TooLong extends Error {}

/** What survives closing the page. */
interface Desk {
  tunes: string[]
  heardIn: [string, string][]
  autoOrder: boolean
  taste: Taste
  wishes: [string, Wish][]
  /** Those of [tunes] that the radio brought. */
  fillers?: string[]
  radio?: boolean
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
  /** Songs nobody asked for: the radio brought them. What the person chooses goes before them. */
  readonly fillers = signal<ReadonlySet<string>>(new Set())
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
  readonly radio: Radio
  readonly diary: Diary
  private readonly dj: Worker
  /** Only while there is something to listen to: the network takes hundreds of megabytes and never gives them back. */
  private ear: Worker | null = null
  private earRest: ReturnType<typeof setTimeout> | undefined
  private output: Promise<Output> | null = null
  private speaker: Output | null = null
  private readonly analyses = new Drawer<Analysis>('analyses')
  private readonly desk = new Drawer<Desk>('desk')
  /** What the DJ has been told about each song: the plan on the page is made of this, and of nothing newer. */
  private readonly taught = new Map<string, Analysis>()
  /** The exact recording each song was heard in: another file of it may start elsewhere, and the beats would be off. */
  private readonly heardIn = new Map<string, string>()
  /** The songs the DJ works with. One that cannot be mixed must not hold up the ones after it. */
  private readonly order: ReadonlySignal<string[]>
  private job = 0
  private busy: { job: number; id: string; stop: AbortController; since: number } | null = null
  /** The next song to listen to, on its way. */
  private early: { id: string; sealed: Promise<DeckAudio>; stop: AbortController } | null = null
  /** Decoding is what takes memory: one at a time. */
  private decoding: Promise<unknown> = Promise.resolve()
  private started = false
  /** The first song's sound, on its way to both threads at once: it plays while it is listened to. */
  private fresh: { id: string; left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> } | null = null
  private saving: ReturnType<typeof setTimeout> | undefined
  /** Jumps asked for so far, and where the last one goes. Until its sound comes out, that is where the music is. */
  private jumps = 0
  private target = 0
  /** Sources whose permission a play has already asked for. */
  private begged: string[] = []
  private asking: { key: string; resolve: (t: Transition[]) => void } | null = null

  constructor(library: Library) {
    this.library = library
    this.dj = new Worker(new URL('../platform/workers/dj.worker.ts', import.meta.url), { type: 'module', name: 'dj' })
    this.dj.onmessage = ({ data }: MessageEvent<FromDj>) => this.fromDj(data)
    this.dj.onerror = this.broken

    this.set = computed(() => {
      const plan = this.plan.value
      if (!plan) return null
      const songs: SetSong[] = []
      for (const id of plan.songs) {
        const analysis = this.taught.get(id)
        if (!analysis) return null
        songs.push({ id, analysis })
      }
      return compileSet(songs, plan.transitions)
    })
    this.changes = computed(() => {
      const plan = this.plan.value
      return (plan?.transitions ?? []).map((_, i) => ({
        from: plan!.songs[i],
        to: plan!.songs[i + 1],
        enters: plan!.spans[i + 1].enters,
        alone: plan!.spans[i + 1].alone,
      }))
    })
    this.leading = computed(() => this.now.value.id)
    this.leadingIndex = computed(() => this.now.value.index)
    this.isMixing = computed(() => this.now.value.mixing !== null)
    this.settled = computed(() => {
      const { id, fixed } = this.now.value
      if (!id || !this.started) return 0
      const last = this.plan.value?.songs[fixed] ?? id
      return this.songs.value.findIndex((s) => s.id === last) + 1
    })
    this.order = computed(() => {
      const plays = (s: Tune) => {
        const h = this.hearing.value.get(s.id)
        return h?.state !== 'failed' || h.stays === true
      }
      return this.songs.value.filter(plays).map((s) => s.id)
    })
    let sent = ''
    effect(() => {
      const ids = this.order.value
      if (sent === ids.join('\n')) return
      sent = ids.join('\n')
      this.tell({ type: 'order', ids })
    })
    effect(() => this.tell({ type: 'taste', taste: this.taste.value }))
    this.diary = new Diary(this)
    this.radio = new Radio(this)
    effect(() => {
      const ids = this.songs.value.map((s) => s.id)
      const lead = ids.indexOf(this.leading.value ?? '')
      const byRadio = (id: string) => this.fillers.value.has(id)
      // What the radio brought and has already played is not worth another day.
      const tunes = ids.filter((id, i) => i >= lead || !byRadio(id))
      this.keep({
        tunes,
        autoOrder: this.autoOrder.value,
        taste: this.taste.value,
        wishes: [...this.wishes.value],
        fillers: tunes.filter(byRadio),
        radio: this.radio.on.value,
      })
    })
    // As the music goes on, songs that were too far to bother with come near.
    effect(() => {
      void this.settled.value
      queueMicrotask(() => void this.listen())
    })
    library.onChange(() => (this.songs.value = this.songs.value.map((s) => library.tune(s.id) ?? s)))
    setInterval(() => this.look(), 125)
    // What failed for lack of a connection deserves another try when there is one; and so does anything that may have been
    // put right in another app, when the person comes back from it.
    const again = () => {
      this.retry()
      this.radio.again()
    }
    addEventListener('online', again)
    const cushion = () => this.tell({ type: 'ahead', seconds: document.hidden ? AHEAD.hidden : AHEAD.visible })
    document.addEventListener('visibilitychange', () => {
      cushion()
      if (!document.hidden) again()
    })
    cushion()
  }

  /** Puts back what was on the desk the last time. */
  async restore(): Promise<void> {
    const desk = await this.desk.get('set')
    if (!desk || this.songs.value.length > 0) return
    for (const [id, audio] of desk.heardIn) this.heardIn.set(id, audio)
    batch(() => {
      const { stay, style } = desk.taste
      // A style of another version is nobody's choice any more.
      this.taste.value = style && STYLES.includes(style) ? { stay, style } : { stay }
      for (const [key, wish] of desk.wishes) {
        const { from, to } = ofPair(key)
        this.wish(from, to, wish)
      }
      this.add(desk.tunes.map((id) => this.library.tune(id)).filter((t) => t !== undefined))
      this.fillers.value = new Set(desk.fillers)
      this.radio.on.value = desk.radio ?? true
      this.autoOrder.value = desk.autoOrder
    })
  }

  // ---- the desk -------------------------------------------------------------------------------------------------------

  add(tunes: Tune[], by: 'person' | 'radio' = 'person'): void {
    const songs = this.songs.value
    const known = new Set(songs.map((s) => s.id))
    const fresh = tunes.filter((s) => !known.has(s.id) && known.add(s.id))
    if (by === 'person') this.claim(tunes.map((s) => s.id))
    if (fresh.length === 0) return
    batch(() => {
      // In an order made by hand nobody else will put them in their place: before what the radio brought.
      const first = this.settled.value
      const filler = by === 'person' && !this.autoOrder.value ? songs.findIndex((s, i) => i >= first && this.fillers.value.has(s.id)) : -1
      this.songs.value = songs.toSpliced(filler < 0 ? songs.length : filler, 0, ...fresh)
      if (by === 'radio') this.fillers.value = new Set([...this.fillers.value, ...fresh.map((s) => s.id)])
      this.hear(fresh.map((s) => [s.id, { state: 'queued' }]))
    })
    void this.listen()
  }

  /** The person wants these, whoever brought them. */
  private claim(ids: string[]): void {
    if (ids.some((id) => this.fillers.value.has(id))) this.fillers.value = new Set([...this.fillers.value].filter((f) => !ids.includes(f)))
  }

  canMove(id: string): boolean {
    return this.songs.value.findIndex((s) => s.id === id) >= this.settled.value
  }

  remove(id: string): void {
    if (!this.canMove(id)) return
    batch(() => {
      this.songs.value = this.songs.value.filter((s) => s.id !== id)
      const next = new Map(this.hearing.value)
      next.delete(id)
      this.hearing.value = next
      this.claim([id])
    })
    if (this.busy?.id === id) this.abandon()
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
      this.claim([id])
    })
  }

  /**
   * The DJ's own order for everything that has not played: what the person chose, and then what the radio brought. Songs it
   * has not heard yet wait at the end.
   */
  arrange(): void {
    const first = this.settled.value
    const songs = this.songs.value
    const fillers = this.fillers.value
    const fixed = songs.slice(0, first)
    const ready = songs.slice(first).filter((s) => this.analysisOf(s.id))
    const rest = songs.slice(first).filter((s) => !this.analysisOf(s.id))
    const byRadio = (s: Tune) => fillers.has(s.id)
    const own = this.sorted(
      ready.filter((s) => !byRadio(s)),
      fixed.findLast((s) => this.analysisOf(s.id)),
    )
    const brought = this.sorted(ready.filter(byRadio), own.at(-1) ?? fixed.findLast((s) => this.analysisOf(s.id)))
    const list = [...fixed, ...own, ...brought, ...rest.filter((s) => !byRadio(s)), ...rest.filter(byRadio)]
    batch(() => {
      this.autoOrder.value = true
      if (list.some((s, i) => s !== songs[i])) this.songs.value = list
    })
  }

  /** Songs already heard, in the order that suits them best after [last]. */
  private sorted(songs: Tune[], last: Tune | undefined): Tune[] {
    const chain = last ? [last, ...songs] : songs
    const heard = chain.map((s) => this.analysisOf(s.id)!)
    // With a handful, each pair is mixed on paper: the voices, the keys and the moment count, and not just the tempo.
    const cost = (a: number, b: number) => stepCost(heard[a], heard[b]) + (chain.length <= FEW ? misfit(heard[a], heard[b]) : 0)
    return bestOrder(chain.length, cost, last ? 0 : undefined)
      .map((i) => chain[i])
      .filter((s) => s !== last)
  }

  /** An empty desk. */
  async clear(): Promise<void> {
    await this.pause()
    this.started = false
    for (const key of this.wishes.value.keys()) this.tell({ type: 'wish', ...ofPair(key), wish: null })
    batch(() => {
      this.songs.value = []
      this.fillers.value = new Set()
      this.hearing.value = new Map()
      this.wishes.value = new Map()
      this.autoOrder.value = true
      this.cameFrom.value = null
      this.plan.value = null
      this.now.value = QUIET
    })
    this.taught.clear()
    this.radio.reset()
    this.abandon()
    this.seek(0)
  }

  // ---- the music ------------------------------------------------------------------------------------------------------

  /** Must be called from a tap the first time: browsers only let sound out after one. */
  async play(): Promise<void> {
    // The sound first: an iPhone only lets it out while the tap still counts, and a permission may take a while.
    if (!this.output) {
      const line = new MessageChannel()
      this.output = Output.open(line.port2)
      this.tell({ type: 'speaker', port: line.port1 }, [line.port1])
    }
    // Some permissions end with the visit, and only a tap can bring them back: this is one. It is asked for once (there is a
    // button for later), and the music does not wait for the answer.
    const asleep = this.asleep().flatMap((s) => (s.wake ? [] : [s.id]))
    for (const id of asleep) if (!this.begged.includes(id)) void this.wake(id)
    this.begged = asleep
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
      // A call came in, or another app took the sound. It really stops, so that the button on the page tells the truth even
      // if the browser gives the sound back by itself; one tap brings it back.
      if (speaker.state !== 'running' && this.playing.value) void this.pause()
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

  /**
   * Sources that wait for a tap of the person: those that need their permission again and hold songs of the set that nobody
   * else can give, and programs of this device that are turned off.
   */
  asleep(): Source[] {
    const stuck = this.songs.value.filter((t) => !t.offers.some((o) => o.available))
    return this.library
      .sources()
      .filter((s) => s.enabled && (s.wake || (s.state === 'expired' && stuck.some((t) => t.offers.some((o) => o.source === s.id)))))
  }

  /** Asks for that permission, or waits for that program to answer, and tries again what failed without it. Call it from a tap. */
  async wake(source: string): Promise<void> {
    try {
      await this.library.connect(source)
      this.retry()
      this.radio.again()
    } catch (e) {
      this.notice.value = e instanceof Error ? e.message : 'No respondió'
    }
  }

  /** Another try for the songs that could not be opened: one of them, or all. */
  retry(id?: string): void {
    const again = this.songs.value.filter((s) => {
      const h = this.hearing.value.get(s.id)
      return (id === undefined || s.id === id) && h?.state === 'failed' && worthRetrying(h.why)
    })
    if (again.length === 0) return
    this.hear(again.map((s) => [s.id, { state: 'queued' }]))
    void this.listen()
  }

  /** To a frame of the set. */
  seek(frame: number): void {
    this.target = Math.max(0, frame)
    this.tell({ type: 'seek', frame: this.target, jump: ++this.jumps })
    this.look()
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
    return this.speaker?.heard(this.jumps) ?? this.target
  }

  /** Set frame before which nothing can be changed any more. */
  fixedUntil(): number {
    return (this.speaker?.mixed(this.jumps) ?? this.heard()) + TOO_LATE * SAMPLE_RATE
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
    if (hear === undefined) return this.tell({ type: 'wish', from, to, wish })
    this.leave()
    // Near enough, until the DJ says where the change is now.
    const change = this.changes.peek().find((c) => c.from === from && c.to === to)
    this.target = Math.max(0, (change?.enters ?? this.heard()) - hear * SAMPLE_RATE)
    this.tell({ type: 'wish', from, to, wish, hear: { seconds: hear, jump: ++this.jumps } })
    this.look()
  }

  /** Whether change [i] of the plan is the person's: asked for, and in the set as it was asked. */
  isMine(i: number): boolean {
    const plan = this.plan.value
    const wish = plan && this.wishFor(plan.songs[i], plan.songs[i + 1])
    if (!wish) return false
    const t = plan.transitions[i]
    return wish.fixed ? sameChange(wish.fixed, t) : wish.style === t.style
  }

  /** Keeps the sound of some songs at hand while the person tries things with them; call it with none when they are done. */
  hold(ids: string[]): void {
    this.tell({ type: 'hold', ids })
  }

  /** Other ideas of the DJ for that change, best first. */
  others(from: string, to: string): Promise<Transition[]> {
    return new Promise((resolve) => {
      this.asking?.resolve([])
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

  /** What the DJ plays a song with: the same, or a sketch while it has not been heard whole. */
  playsWith(id: string): Analysis | null {
    return this.taught.get(id) ?? null
  }

  /** Something to draw a song with, from the first second. */
  waveOf(id: string): Uint8Array | null {
    const h = this.hearing.value.get(id)
    const known = h?.state === 'ready' ? h.analysis.wave : h?.state === 'listening' ? h.wave : undefined
    // One that failed after it had been heard is still drawn where it played.
    return known ?? this.taught.get(id)?.wave ?? null
  }

  // ---- behind the desk ------------------------------------------------------------------------------------------------

  private tell(m: ToDj, transfer: Transferable[] = []): void {
    this.dj.postMessage(m, transfer)
  }

  private teach(id: string, analysis: Analysis): void {
    this.taught.set(id, analysis)
    this.tell({ type: 'learn', id, analysis })
  }

  private hear(entries: [string, Hearing][]): void {
    this.hearing.value = new Map([...this.hearing.value, ...entries])
  }

  private fromDj(m: FromDj): void {
    switch (m.type) {
      case 'planned':
        if (m.plan.jumped !== undefined) this.target = m.plan.jumped
        batch(() => {
          this.plan.value = m.plan
          this.look()
        })
        break
      case 'others':
        if (this.asking?.key !== pairKey(m.from, m.to)) break
        this.asking.resolve(m.transitions)
        this.asking = null
        break
      case 'wished':
        this.wishes.value = new Map(this.wishes.value).set(pairKey(m.from, m.to), m.wish)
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
      const { left, right } = await this.sound(id, new AbortController().signal)
      this.tell({ type: 'sound', id, left, right }, [left.buffer, right.buffer])
    } catch (e) {
      this.tell({ type: 'no-sound', id })
      if (!(e instanceof AnotherFile)) this.fail(id, failure(e), true)
    }
  }

  /** The sound of a song, from the very recording it was heard in. */
  async sound(id: string, signal: AbortSignal): Promise<{ left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> }> {
    const { left, right, audio } = await this.open(id, signal)
    const before = this.heardIn.get(id)
    if (before !== undefined && before !== audio) {
      this.hearAnew(id)
      throw new AnotherFile()
    }
    return { left, right }
  }

  /** The file it was heard in is gone and there is another one in its place: what is known about its beats does not hold. */
  private hearAnew(id: string): void {
    const at = this.plan.value?.songs.indexOf(id) ?? -1
    // What has played cannot be thought again: it is left as it was, and said.
    if (this.started && at >= 0 && at <= this.now.value.fixed) return this.fail(id, { state: 'failed', why: 'changed', detail: '' }, true)
    this.heardIn.delete(id)
    this.taught.delete(id)
    this.tell({ type: 'forget', id })
    this.hear([[id, { state: 'queued' }]])
    void this.listen()
  }

  /** [lost]: the DJ asked for its sound and cannot have it. */
  private fail(id: string, why: Hearing & { state: 'failed' }, lost = false): void {
    const at = this.started ? (this.plan.value?.songs.indexOf(id) ?? -1) : -1
    const { index } = this.now.value
    this.hear([[id, { ...why, stays: at >= 0 && (at < index || (at === index && !lost)) }]])
  }

  private async open(id: string, signal: AbortSignal, onProgress?: (share: number) => void) {
    const { library } = this
    if ((library.tune(id)?.seconds ?? 0) > LONGEST) throw new TooLong()
    const known = this.heardIn.get(id)
    const i = this.songs.value.findIndex((s) => s.id === id)
    const neighbours = [this.songs.value[i - 1], this.songs.value[i + 1]].flatMap((s) => (s ? [s.id] : []))
    const request = { neighbours, signal, onProgress }
    const early = this.early?.id === id && onProgress ? this.early : null
    if (early) {
      this.early = null
      signal.addEventListener('abort', () => early.stop.abort(), { once: true })
    }
    const coming = early?.sealed ?? library.openForDeck(id, { ...request, audio: known })
    const sealed = await coming.catch((e: unknown) => {
      if ((known === undefined && !early) || signal.aborted) throw e
      return library.openForDeck(id, request)
    })
    signal.throwIfAborted()
    if (sealed.notice) this.notice.value = sealed.notice
    const turn = this.decoding.then(() => {
      signal.throwIfAborted()
      const bytes = library.unseal(sealed)
      if (bytes.byteLength > HEAVIEST) throw new TooLong()
      return decode(bytes)
    })
    this.decoding = turn.catch(() => {})
    return { ...(await turn), audio: sealed.audio }
  }

  /** Brings the song after the one being listened to meanwhile: on a phone, getting it may take as long as hearing it. */
  private bringNext(): void {
    const next = this.mostUrgent()
    if (this.early && this.early.id !== next?.id) {
      this.early.stop.abort()
      this.early = null
    }
    if (!next || this.early || this.heardIn.has(next.id) || (next.seconds ?? 0) > LONGEST) return
    const stop = new AbortController()
    const sealed = this.library.openForDeck(next.id, { neighbours: [], signal: stop.signal })
    sealed.catch(() => {})
    this.early = { id: next.id, sealed, stop }
  }

  /** What plays next comes first, whatever the order they arrived in. */
  private mostUrgent(): Tune | undefined {
    const songs = this.songs.peek()
    const near = this.settled.peek() + REACH
    const here = new Set(
      this.library
        .sources()
        .filter((s) => s.here)
        .map((s) => s.id),
    )
    // Far away, only what costs nothing to bring: a file of this device, or a song heard on another day.
    const cheap = (s: Tune) => this.heardIn.has(s.id) || s.offers.some((o) => o.available && here.has(o.source))
    const due = songs.map((s, i) => this.hearing.peek().get(s.id)?.state === 'queued' && (i < near || cheap(s)))
    const lead = songs.findIndex((s) => s.id === this.now.peek().id)
    return songs.find((_, i) => due[i] && i >= lead) ?? songs.find((_, i) => due[i])
  }

  /** Has the most urgent song listened to. */
  private async listen(): Promise<void> {
    if (this.busy) return
    const next = this.mostUrgent()
    if (!next) return this.restEar()
    const { id } = next
    const busy = (this.busy = { job: ++this.job, id, stop: new AbortController(), since: performance.now() })
    const { signal } = busy.stop
    this.hear([[id, { state: 'opening', share: 0 }]])
    try {
      const before = this.heardIn.get(id)
      if (before && (await this.recall(id, before))) return this.done(busy.job)
      // It gets ready while the song comes.
      this.wakeEar()
      const { left, right, audio } = await this.open(id, signal, (share) => {
        if (!signal.aborted) this.hear([[id, { state: 'opening', share }]])
      })
      signal.throwIfAborted()
      this.heardIn.set(id, audio)
      if (await this.recall(id, audio)) return this.done(busy.job)
      signal.throwIfAborted()
      this.hear([[id, { state: 'listening', share: 0 }]])
      this.fresh = this.opens(id) ? { id, left: left.slice(), right: right.slice() } : null
      this.wakeEar().postMessage({ type: 'listen', job: busy.job, left, right } satisfies ToEar, [left.buffer, right.buffer])
      this.bringNext()
    } catch (e) {
      if (!signal.aborted) this.fail(id, failure(e))
      this.done(busy.job)
    }
  }

  private wakeEar(): Worker {
    clearTimeout(this.earRest)
    if (!this.ear) {
      this.ear = new Worker(new URL('../platform/workers/ear.worker.ts', import.meta.url), { type: 'module', name: 'ear' })
      this.ear.onmessage = ({ data }: MessageEvent<FromEar>) => this.fromEar(data)
      this.ear.onerror = this.broken
    }
    return this.ear
  }

  /** Nothing left to listen to. It waits a little, in case more songs are on their way. */
  private restEar(): void {
    clearTimeout(this.earRest)
    this.earRest = setTimeout(() => {
      this.ear?.terminate()
      this.ear = null
    }, EAR_WAITS)
  }

  private readonly broken = (e: ErrorEvent): void => {
    console.error('[booth]', e.message || 'a thread could not start')
    this.notice.value = 'Algo no cargó bien. Recargá la página'
  }

  /** Leaves the song being listened to halfway and goes on with whatever is next. */
  private abandon(): void {
    const { busy } = this
    if (!busy) return
    busy.stop.abort()
    this.ear?.postMessage({ type: 'cancel', job: busy.job } satisfies ToEar)
    this.busy = null
    this.fresh = null
    void this.listen()
  }

  /** It is the first one, and there is nothing to play yet: it can start on a sketch, while it is listened to. */
  private opens(id: string): boolean {
    return this.order.value[0] === id && !this.taught.has(id)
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
    const { wave, glimpse } = known?.state === 'listening' ? known : {}
    if (id && onDesk) {
      switch (m.type) {
        case 'sketch':
          if (this.opens(id)) this.teach(id, m.analysis)
          break
        case 'wave':
          this.hear([[id, { state: 'listening', share: 0.05, wave: m.wave }]])
          break
        case 'glimpse':
          if (known?.state === 'listening') this.hear([[id, { ...known, glimpse: m.glimpse }]])
          break
        case 'progress':
          this.hear([
            [
              id,
              {
                state: 'listening',
                share:
                  m.step === 'listening'
                    ? 0.05 + m.share * 0.1
                    : m.step === 'beats'
                      ? 0.15 + 0.5 * m.share
                      : m.step === 'voice'
                        ? 0.65 + 0.3 * m.share
                        : 0.97,
                wave,
                glimpse,
              },
            ],
          ])
          break
        case 'heard':
          this.fresh = null
          void this.analyses.put(this.heardIn.get(id)!, m.analysis)
          this.learn(id, m.analysis)
          break
        case 'failed': {
          // If it is already playing on its sketch, it goes on to its end, and the next one starts clean.
          const sketch = this.taught.get(id)
          if (sketch?.sketch && this.started) this.teach(id, { ...beatless(sketch), wave: wave ?? sketch.wave })
          this.fresh = null
          this.fail(id, { state: 'failed', why: m.reason, detail: m.message })
          break
        }
      }
    }
    if (m.type === 'heard' || m.type === 'failed') this.done(m.job)
  }

  private learn(id: string, analysis: Analysis): void {
    this.teach(id, analysis)
    this.hear([[id, { state: 'ready', analysis }]])
    const { bpm } = analysis.grid
    this.library.heard(id, {
      bpm,
      key: analysis.key && analysis.key.confidence > 0.3 ? { tonic: analysis.key.tonic, minor: analysis.key.minor } : undefined,
    })
    if (this.autoOrder.value) this.arrange()
  }

  private keep(part: Omit<Desk, 'heardIn'>): void {
    clearTimeout(this.saving)
    this.saving = setTimeout(
      () =>
        void this.desk.put('set', {
          ...part,
          heardIn: part.tunes.flatMap((id) => (this.heardIn.has(id) ? [[id, this.heardIn.get(id)!] as [string, string]] : [])),
        }),
      400,
    )
  }

  private atTheEnd(): boolean {
    const plan = this.plan.value
    return plan !== null && plan.length > 0 && this.heard() >= plan.length
  }

  /** Where we are, a few times a second: for everything written in words and numbers. */
  private look(): void {
    const plan = this.plan.value
    if (!plan || plan.spans.length === 0) {
      if (this.now.value !== QUIET) this.now.value = QUIET
      return
    }
    const at = this.heard()
    const until = this.fixedUntil()
    let index = 0
    let fixed = 0
    for (let i = 0; i < plan.spans.length; i++) {
      if (plan.spans[i].alone <= at) index = i
      if (plan.spans[i].enters < until) fixed = i
    }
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
      fixed,
    }
    const before = this.now.value
    if (Object.entries(now).some(([k, v]) => before[k as keyof Now] !== v)) this.now.value = now
    const more = this.songs.value.some((s) => ['queued', 'opening', 'listening'].includes(this.hearing.value.get(s.id)?.state ?? ''))
    if (this.playing.value && !next && !more && this.atTheEnd()) void this.pause()
  }
}

/** Its file is not the one that was heard. */
class AnotherFile extends Error {}

/** Failures that may go away by themselves, or with a little help. */
export const worthRetrying = (why: Failure) => why === 'refused' || why === 'error' || why === 'changed'

function ofPair(key: string): { from: string; to: string } {
  const [from, to] = key.split('>')
  return { from, to }
}

function failure(e: unknown): Hearing & { state: 'failed' } {
  if (e instanceof UnplayableError) return { state: 'failed', why: 'format', detail: '' }
  if (e instanceof TooLong) return { state: 'failed', why: 'long', detail: '' }
  if (e instanceof CannotPlay) return { state: 'failed', why: 'refused', detail: e.message }
  return { state: 'failed', why: 'error', detail: e instanceof Error ? e.message : String(e) }
}
