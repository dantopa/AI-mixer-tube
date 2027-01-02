import { Deck } from './deck.ts'
import { Limiter } from './limiter.ts'
import type { Clip, SetTimeline } from './timeline.ts'
import { HOP, type ReadSource } from './vocoder.ts'

/** Hops rendered and thrown away after a jump, so that the vocoders and the limiter are already going. */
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
  private readonly limiter = new Limiter()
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
      if (!same) continue
      deck.replace(same)
      this.decks.set(same, deck)
    }
  }

  /** To the first hop from [frame] on: never a hair before it, which could still be the song before. */
  seek(frame: number): void {
    const target = Math.max(0, Math.ceil(frame / HOP - 1e-6))
    this.decks.clear()
    this.limiter.reset()
    this.preroll = Math.min(PREROLL, target)
    this.hop = target - this.preroll
  }

  /** Songs needed to render from here for [frames] more, with the run-up that follows a jump. */
  needed(frames: number): string[] {
    const from = (this.hop - 1) * HOP
    const to = this.position + frames
    return [...new Set(this.timeline.clips.filter((c) => c.start < to && c.end > from).map((c) => c.track))]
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
      if (clip.start >= at + HOP || clip.end <= at) {
        this.decks.delete(clip)
        continue
      }
      let deck = this.decks.get(clip)
      if (!deck) {
        const read = this.sources(clip.track)
        if (!read) continue
        deck = new Deck(clip, read)
        this.decks.set(clip, deck)
      }
      const { fader } = clip.knobs
      const dry = deck.render(k)
      const step = HOP / FADER_STEPS
      for (let s = 0; s < FADER_STEPS; s++) {
        const f0 = at + s * step
        const g0 = fader.value(f0) * clip.gain
        const slope = (fader.value(f0 + step) * clip.gain - g0) / step
        for (let i = 0; i < step; i++) {
          const j = s * step + i
          const g = g0 + slope * i
          left[j] += dry.left[j] * g
          right[j] += dry.right[j] * g
        }
      }
    }
    this.limiter.process(left, right)
  }
}
