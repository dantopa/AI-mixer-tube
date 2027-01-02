import { computed, effect, signal, type ReadonlySignal } from '@preact/signals'
import type { Analysis } from '../core/analysis/analyze.ts'
import { keySteps } from '../core/mix/order.ts'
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
 * How far from the tempo and the key of the person's song one it brings may be (steps on the wheel of keys): two songs that
 * do not meet are a cut, not a mix, and who knows songs that are alike says nothing about either. It looks for the good ones first; after that many that
 * were not, it asks for less, and in the end the music matters more than the mix.
 */
const MEETS: { misfits: number; gap: number; steps: number }[] = [
  { misfits: 6, gap: 0.07, steps: 2 },
  { misfits: 12, gap: 0.07, steps: 6.25 },
  { misfits: 18, gap: MAX_BEND, steps: 6.25 },
]
/** Seconds before a change of song in which the next one is no longer turned down: there is no time to get another. */
const NO_TIME = 60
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
      return AHEAD - coming.filter((s) => booth.hearing.value.get(s.id)?.state !== 'failed').length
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

  /** Takes out of the set what it brought and could not be played: nobody chose it, so nobody has to hear about it. */
  private judge(): void {
    const { booth } = this
    for (const { id } of booth.songs.value) {
      if (!booth.fillers.value.has(id)) continue
      const h = booth.hearing.value.get(id)
      if (h?.state === 'ready' && !this.proven.has(id)) {
        this.calm()
        if (this.meets(h.analysis)) this.proven.add(id)
        else if (booth.canMove(id)) queueMicrotask(() => this.turnDown(id))
      }
      if (h?.state === 'failed' && booth.canMove(id)) queueMicrotask(() => this.discard(id, h))
    }
  }

  /** Whether a song goes with the one the person chose. */
  private meets(song: Analysis): boolean {
    const own = this.booth.analysisOf(this.choice()?.id ?? '')
    if (!own) return true
    const asks = MEETS.find((m) => this.misfits < m.misfits)
    return !asks || (tempoGap(own.grid.bpm, song.grid.bpm) <= asks.gap && keySteps(own.key, song.key) <= asks.steps)
  }

  /** A good song for another moment. */
  private turnDown(id: string): void {
    const { booth } = this
    if (this.proven.has(id) || !booth.hearing.peek().has(id) || !booth.canMove(id)) return
    const own = this.choice()?.id ?? ''
    if (own !== this.follows) [this.follows, this.misfits] = [own, 0]
    const { nextIn, id: playing } = booth.now.peek()
    const coming = booth.songs.peek()
    const next = coming[coming.findIndex((s) => s.id === playing) + 1]?.id
    if (
      next === id &&
      nextIn !== null &&
      nextIn < NO_TIME &&
      !coming.some((s) => s.id !== id && this.proven.has(s.id) && booth.canMove(s.id))
    ) {
      this.proven.add(id)
      return
    }
    this.misfits++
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
