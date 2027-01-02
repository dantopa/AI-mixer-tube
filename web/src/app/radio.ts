import { computed, effect, signal, type ReadonlySignal } from '@preact/signals'
import type { Analysis } from '../core/analysis/analyze.ts'
import { keySteps, misfit } from '../core/mix/order.ts'
import { MAX_BEND, tempoGap } from '../core/mix/planner.ts'
import { worthRetrying, type Booth, type Hearing } from './booth.ts'
import type { Tune } from './library.ts'

/**
 * Songs kept after the one playing. Each is a download and a while of the processor; with three, the DJ still has which one
 * to choose, and any of them may turn out to be useless without the music stopping.
 */
const AHEAD = 3
/** Seconds: less is a jingle, more is somebody else's whole set. */
const SIZES = { least: 60, most: 600 }
/** Milliseconds before asking again when it did not work. Twice as long every time in a row, up to ten minutes. */
const REST = { least: 20_000, most: 600_000 }
/**
 * How far from the tempo and the key of the person's song one it brings may be (steps on the wheel of keys): who knows songs
 * that are alike says nothing about either. It looks for the good ones first, and after that many that were not, it asks
 * for less. Never so little that the two could not be mixed.
 */
const GOES: { misfits: number; gap: number; steps: number }[] = [
  { misfits: 4, gap: 0.07, steps: 2 },
  { misfits: 8, gap: 0.09, steps: 4 },
  { misfits: Infinity, gap: 0.12, steps: 6.25 },
]
/** Songs in a row that could not be played. One is a broken song; two, something else is broken. */
const STRIKES = 2

/**
 * The radio: when the songs are running out it goes for more, like the last one the person chose, so that the music does
 * not stop. It never touches what the person put in the set, and whatever they choose goes before what it brought.
 */
export class Radio {
  /** The person wants it. Whether it can do anything about it is up to the sources: see [able]. */
  readonly on = signal(true)
  /** Some source knows songs that go with others. */
  readonly able = signal(false)
  private readonly booth: Booth
  private readonly lacking: ReadonlySignal<number>
  /** Everything it has brought: once is enough, also for what did not work and for what the person took out. */
  private readonly brought = new Set<string>()
  /** Songs it has already asked about. */
  private readonly asked = new Set<string>()
  /** What is left of the last answer, the closest first. */
  private pool: Tune[] = []
  private search: AbortController | null = null
  /** What it brought that turned out well. */
  private readonly proven = new Set<string>()
  /** The song of the person's whose tempo it follows, and those it has turned down for it. */
  private follows = ''
  private misfits = 0
  /** One that does not go with the person's song, kept in case nothing better comes in time. */
  private readonly spare = signal('')
  private strikes = 0
  private rest = REST.least
  private alarm: ReturnType<typeof setTimeout> | undefined

  constructor(booth: Booth) {
    this.booth = booth
    const { library } = booth
    const look = () => {
      this.able.value = library.sources().some((s) => s.similar && s.enabled && s.state === 'ready')
    }
    look()
    library.onChange(look)
    this.lacking = computed(() => {
      if (!this.on.value || !this.able.value || !booth.playing.value) return 0
      const songs = booth.songs.value
      const coming = songs.slice(songs.findIndex((s) => s.id === booth.leading.value) + 1)
      return AHEAD - coming.filter((s) => s.id !== this.spare.value && booth.hearing.value.get(s.id)?.state !== 'failed').length
    })
    effect(() => {
      if (this.lacking.value > 0) queueMicrotask(() => void this.bring())
    })
    effect(() => this.judge())
  }

  /** The desk was emptied: whatever comes next has nothing to do with it. */
  reset(): void {
    this.search?.abort()
    this.pool = []
    this.follows = ''
    this.misfits = 0
    this.spare.value = ''
    for (const memory of [this.brought, this.asked, this.proven]) memory.clear()
    clearTimeout(this.alarm)
    this.alarm = undefined
    this.calm()
  }

  /** Something may have changed: if it was waiting for another try, this is it. */
  again(): void {
    if (!this.alarm) return
    clearTimeout(this.alarm)
    this.alarm = undefined
    void this.bring()
  }

  /** A handful of songs like that one, for the person: they are as theirs as any other. Tells how many there were. */
  async more(id: string, many = 8): Promise<number> {
    const { booth } = this
    const inSet = booth.songs.peek().map((s) => s.id)
    const songs = this.useful(await booth.library.similar(id, inSet, AbortSignal.timeout(30_000))).slice(0, many)
    booth.add(songs)
    booth.library.keep(songs.map((s) => s.id))
    return songs.length
  }

  private async bring(): Promise<void> {
    if (this.search || this.alarm || this.lacking.peek() <= 0) return
    const { booth } = this
    const { signal } = (this.search = new AbortController())
    try {
      const own = this.choice()
      // A new choice of the person's changes the course.
      if (own && !this.asked.has(own.id)) this.pool = []
      for (const seed of [...(own ? [own] : []), ...this.playable().filter((s) => booth.fillers.peek().has(s.id))]) {
        if (this.useful(this.pool).length > 0) break
        if (this.asked.has(seed.id)) continue
        const inSet = booth.songs.peek().map((s) => s.id)
        this.pool = await booth.library.similar(seed.id, [...inSet, ...this.brought], signal)
        this.asked.add(seed.id)
      }
      const songs = this.useful(this.pool).slice(0, Math.max(0, this.lacking.peek()))
      // Every song has been asked about, and nobody knows of anything new: all over again in a while.
      if (songs.length === 0 && this.lacking.peek() > 0) {
        this.asked.clear()
        this.wait()
      }
      for (const s of songs) this.brought.add(s.id)
      booth.add(songs, 'radio')
      booth.library.keep(songs.map((s) => s.id))
    } catch (e) {
      if (!signal.aborted) this.wait(e instanceof Error ? e.message : undefined)
    } finally {
      this.search = null
    }
    if (this.lacking.peek() > 0) queueMicrotask(() => void this.bring())
  }

  /** The last one the person chose: what it brings has to go with that. */
  private choice(): Tune | undefined {
    return this.playable().find((s) => !this.booth.fillers.peek().has(s.id))
  }

  /** The songs of the set that can be played, the last one first. */
  private playable(): Tune[] {
    const { songs, hearing } = this.booth
    return songs
      .peek()
      .filter((s) => hearing.peek().get(s.id)?.state !== 'failed')
      .reverse()
  }

  /** What can be played out of what it was told. */
  private useful(songs: Tune[]): Tune[] {
    const inSet = new Set(this.booth.songs.peek().map((s) => s.id))
    const size = ({ seconds }: Tune) => seconds === undefined || (seconds >= SIZES.least && seconds <= SIZES.most)
    return songs.filter((s) => size(s) && !inSet.has(s.id) && !this.brought.has(s.id) && s.offers.some((o) => o.mixable))
  }

  /**
   * Takes out of the set what it brought and is no use: nobody chose it, so nobody has to hear about it. What could play
   * but does not go with the person's song stays as a spare until there is something better: with nothing ready when a song
   * runs out, there is no mix at all.
   */
  private judge(): void {
    const { booth } = this
    for (const { id } of booth.songs.value) {
      if (!booth.fillers.value.has(id)) continue
      const h = booth.hearing.value.get(id)
      if (h?.state === 'failed' && booth.canMove(id)) queueMicrotask(() => this.discard(id, h))
      // A glimpse is enough to see that it would be a cut, and saves most of the work.
      if (h?.state === 'listening' && h.glimpse && !this.meets(h.glimpse.bpm) && booth.canMove(id)) queueMicrotask(() => this.turnDown(id))
      if (h?.state !== 'ready' || this.proven.has(id) || this.spare.peek() === id) continue
      this.calm()
      if (this.goes(h.analysis)) this.prove(id)
      else if (booth.canMove(id)) queueMicrotask(() => this.keepOrNot(id, h.analysis))
    }
  }

  private prove(id: string): void {
    this.proven.add(id)
    this.misfits = 0
    const spare = this.spare.peek()
    queueMicrotask(() => {
      if (spare && this.booth.canMove(spare)) this.booth.remove(spare)
      this.spare.value = ''
    })
  }

  /** One that does not go: it is only worth something if there is nothing else, and it is the least bad. */
  private keepOrNot(id: string, song: Analysis): void {
    const { booth } = this
    if (this.proven.has(id) || this.spare.peek() === id || !booth.songs.peek().some((s) => s.id === id)) return
    const better = booth.songs.peek().some((s) => this.proven.has(s.id) && booth.canMove(s.id))
    if (better || !booth.canMove(id)) return this.turnDown(id)
    const spare = this.spare.peek()
    const last = booth.analysisOf(spare)
    const lead = booth.analysisOf(booth.leading.peek() ?? '')
    this.follow()
    if (last && booth.canMove(spare)) {
      if (lead && misfit(lead, last) <= misfit(lead, song)) return this.turnDown(id)
      booth.remove(spare)
    }
    this.misfits++
    this.spare.value = id
  }

  /** What it is looking for changes with what the person chooses. */
  private follow(): void {
    const own = this.choice()?.id ?? ''
    if (own !== this.follows) [this.follows, this.misfits] = [own, 0]
  }

  private own(): Analysis | null {
    return this.booth.analysisOf(this.choice()?.id ?? '')
  }

  /** Whether there is any way of mixing a song at that tempo with the one the person chose. */
  private meets(bpm: number): boolean {
    const own = this.own()
    return !own || tempoGap(own.grid.bpm, bpm) <= MAX_BEND * 0.9
  }

  /** Whether a song goes with the one the person chose. */
  private goes(song: Analysis): boolean {
    const own = this.own()
    if (!own) return true
    const asks = GOES.find((m) => this.misfits < m.misfits) ?? GOES.at(-1)!
    return tempoGap(own.grid.bpm, song.grid.bpm) <= asks.gap && keySteps(own.key, song.key) <= asks.steps
  }

  /** A good song for another moment. */
  private turnDown(id: string): void {
    const { booth } = this
    if (this.proven.has(id) || !booth.songs.peek().some((s) => s.id === id) || !booth.canMove(id)) return
    this.follow()
    this.misfits++
    booth.diary.write(`Devuelto: ${booth.diary.name(id)}, no va con ${booth.diary.name(this.follows)}`)
    booth.remove(id)
  }

  private discard(id: string, { why, detail }: Extract<Hearing, { state: 'failed' }>): void {
    if (!this.booth.hearing.peek().has(id)) return
    this.booth.remove(id)
    // One without a pulse, or too long, says nothing about the next one.
    if (!worthRetrying(why) || ++this.strikes < STRIKES) return
    // Before bringing more songs to the same end, the sources have to answer a question.
    this.pool = []
    this.asked.clear()
    this.wait(detail)
  }

  /** It did not work. Said once, and tried again later. */
  private wait(why?: string): void {
    if (this.alarm) return
    if (why && this.rest === REST.least) this.booth.notice.value = why
    this.alarm = setTimeout(() => {
      this.alarm = undefined
      void this.bring()
    }, this.rest)
    this.rest = Math.min(REST.most, this.rest * 2)
  }

  /** All is well again. */
  private calm(): void {
    this.strikes = 0
    this.rest = REST.least
  }
}
