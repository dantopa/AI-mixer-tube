import { Deck } from './deck.ts'
import { Echo } from './echo.ts'
import { Limiter } from './limiter.ts'
import type { Clip, SetTimeline } from './timeline.ts'
import { HOP, type ReadSource } from './vocoder.ts'

/** Hops rendered and thrown away after a jump, so that the vocoders, the limiter and the start of an echo are already going. */
const PREROLL = 12
/** The fader is read this many times per hop: a cut must be a cut. */
const FADER_STEPS = 8

export type Sources = (track: string) => ReadSource | null

/**
 * Turns a [SetTimeline] into sound, one hop after another. It holds no clock and knows no device: a worker drives it a
 * little ahead of the speaker, the export drives it as fast as it goes, and both get the same samples.
 */
export class SetRenderer {
  private timeline: SetTimeline
  private readonly sources: Sources
  private readonly decks = new Map<Clip, Deck>()
  private readonly echoes = new Map<Clip, Echo>()
  private readonly limiter = new Limiter()
  private readonly sendL = new Float32Array(HOP)
  private readonly sendR = new Float32Array(HOP)
  private hop = 0
  private preroll = 0

  constructor(timeline: SetTimeline, sources: Sources) {
    this.timeline = timeline
    this.sources = sources
  }

  /** Set frame the next [render] starts at. */
  get position(): number {
    return (this.hop + this.preroll) * HOP
  }

  get ended(): boolean {
    return this.position >= this.timeline.length + HOP
  }

  /**
   * Swaps the timeline under the music. Clips that start at the same frame of the same song keep their deck: their past is
   * the same, so what is sounding goes on without a seam.
   */
  update(timeline: SetTimeline): void {
    this.timeline = timeline
    for (const [old, deck] of [...this.decks]) {
      const same = timeline.clips.find((c) => c.track === old.track && c.start === old.start)
      this.decks.delete(old)
      const echo = this.echoes.get(old)
      this.echoes.delete(old)
      if (!same) continue
      deck.replace(same)
      this.decks.set(same, deck)
      if (echo && same.echo?.delay === echo.settings.delay) {
        echo.settings = same.echo
        this.echoes.set(same, echo)
      }
    }
  }

  /** To the first hop from [frame] on: never a hair before it, which could still be the song before. */
  seek(frame: number): void {
    const target = Math.max(0, Math.ceil(frame / HOP - 1e-6))
    this.decks.clear()
    this.echoes.clear()
    this.limiter.reset()
    this.preroll = Math.min(PREROLL, target)
    this.hop = target - this.preroll
  }

  /** Songs needed to render from here for [frames] more, with the run-up that follows a jump. */
  needed(frames: number): string[] {
    const from = (this.hop - 1) * HOP
    const to = this.position + frames
    return [...new Set(this.timeline.clips.filter((c) => c.start < to && tail(c) > from).map((c) => c.track))]
  }

  /**
   * The next hop, written over [left] and [right] (HOP frames). Returns false, without moving, when a song it needs has
   * not been loaded yet.
   */
  render(left: Float32Array, right: Float32Array): boolean {
    for (const track of this.needed(HOP)) if (!this.sources(track)) return false
    while (this.preroll > 0) {
      this.mix(left, right)
      this.preroll--
    }
    this.mix(left, right)
    return true
  }

  /** Gain reduction (dB) since last asked. */
  takeReduction(): number {
    return this.limiter.takeReduction()
  }

  private mix(left: Float32Array, right: Float32Array): void {
    left.fill(0)
    right.fill(0)
    const k = this.hop++
    const at = k * HOP
    for (const clip of this.timeline.clips) {
      if (clip.start >= at + HOP || tail(clip) <= at) {
        this.decks.delete(clip)
        this.echoes.delete(clip)
        continue
      }
      const sounding = clip.end > at
      let deck = this.decks.get(clip)
      if (!deck) {
        const read = this.sources(clip.track)
        if (!read) continue
        deck = new Deck(clip, read)
        this.decks.set(clip, deck)
      }
      const { fader, send } = clip.knobs
      const { sendL, sendR } = this
      sendL.fill(0)
      sendR.fill(0)
      if (sounding) {
        const dry = deck.render(k)
        const step = HOP / FADER_STEPS
        for (let s = 0; s < FADER_STEPS; s++) {
          const f0 = at + s * step
          const g0 = fader.value(f0) * clip.gain
          const slope = (fader.value(f0 + step) * clip.gain - g0) / step
          const e0 = clip.echo ? send.value(f0) * clip.gain : 0
          const eSlope = clip.echo ? (send.value(f0 + step) * clip.gain - e0) / step : 0
          for (let i = 0; i < step; i++) {
            const j = s * step + i
            const g = g0 + slope * i
            left[j] += dry.left[j] * g
            right[j] += dry.right[j] * g
            const e = e0 + eSlope * i
            sendL[j] = dry.left[j] * e
            sendR[j] = dry.right[j] * e
          }
        }
      }
      if (clip.echo) {
        let echo = this.echoes.get(clip)
        if (!echo) this.echoes.set(clip, (echo = new Echo(clip.echo)))
        echo.process(sendL, sendR, left, right, at)
      }
    }
    this.limiter.process(left, right)
  }
}

/** Frame at which nothing of a clip is left, echo included. */
const tail = (c: Clip) => (c.echo ? Math.max(c.end, c.echo.until) : c.end)
