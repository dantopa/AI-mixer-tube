import { SAMPLE_RATE } from '../audio.ts'
import { Curve, type Point, type Shape } from '../engine/curve.ts'
import type { Knobs } from '../engine/timeline.ts'

/**
 * The ways this DJ takes a crowd from one song to the next.
 *
 *  - blend: the new song comes in under the old one without its bass, the basses change hands on the 1, and the old band
 *           plays on under the new one until it is gone.
 *  - cut:   the new one starts on the 1 where the old one stops. For songs that do not go together.
 */
export type Style = 'blend' | 'cut'

export const STYLES: readonly Style[] = ['blend', 'cut']

/** One planned change of song. Beats are indices into each song's own grid. */
export interface Transition {
  style: Style
  /** Beat of the outgoing song on which the mix starts. */
  outBeat: number
  /** Beat of the incoming song that falls on it. */
  inBeat: number
  /** How many beats the two play together (0 for a cut). */
  beats: number
  /** Beat of the mix where the bass, and the lead, change hands. */
  swap: number
  /** Beats of a bar of the mix. */
  perBar: number
  /** Grid beats each song spends per beat of the mix: 2 for the one that counts twice as fast. */
  outStep: 1 | 2
  inStep: 1 | 2
  /** Fine shift (seconds) of the incoming song: positive brings its hits forward in time. */
  nudge: number
  /**
   * From the change of hands on, the outgoing song goes round a few of its beats instead of going on: the first ones after
   * the change, or when negative the last ones before it.
   */
  loop?: number
}

/** Set frames of the beats of a mix, `beats + 1` of them; fractions of a beat fall in between. */
export class MixClock {
  readonly at: Float64Array

  constructor(at: Float64Array) {
    this.at = at
  }

  /** Frame of beat [b], which may be fractional or outside the mix. */
  frame(b: number): number {
    const last = this.at.length - 1
    if (last < 1) return this.at[0] + b * (SAMPLE_RATE / 2)
    const i = Math.min(last - 1, Math.max(0, Math.floor(b)))
    return this.at[i] + (b - i) * (this.at[i + 1] - this.at[i])
  }

  beatFrames(b: number): number {
    const i = Math.min(this.at.length - 2, Math.max(0, Math.floor(b)))
    return this.at.length > 1 ? this.at[i + 1] - this.at[i] : SAMPLE_RATE / 2
  }
}

export interface MixMoves {
  out: Partial<Knobs>
  in: Partial<Knobs>
}

/** A bass that starts this early (frames) is fully there when the kick lands: the filter bank smears it that much. */
const BASS_AHEAD = 1100

/** The knob moves of a transition, on the set's timeline. */
export function movesOf(t: Transition, clock: MixClock): MixMoves {
  const n = t.beats
  const s = t.swap
  const curve = (...points: [beat: number, value: number, shape?: Shape, shift?: number][]) => {
    let last = -Infinity
    return new Curve(
      points.map(([b, value, shape, shift = 0]): Point => ({ at: (last = Math.max(last, clock.frame(b) + shift)), value, shape })),
    )
  }
  if (t.style === 'cut' || n === 0)
    return { in: { fader: curve([0, 1]) }, out: { fader: curve([0, 1, 'line', -400], [0, 0, 'line', -80]) } }
  const lead = Math.min(4, s / 2)
  const leave = Math.max(s, n - Math.max(t.perBar, (n - s) * 0.4))
  return {
    in: {
      fader: curve([0, 0], [Math.max(1, Math.min(t.perBar, s * 0.5)), 1, 'power-in']),
      low: curve([Math.max(0, s - 0.25), 0], [s, 1, 'smooth', -BASS_AHEAD]),
      // Its band is heard from the start; the front of the stage is still the other's.
      mid: curve([0, 0.65], [s - lead, 0.8], [s, 1, 'smooth']),
      high: Curve.flat(1),
    },
    out: {
      fader: curve([leave, 1], [n, 0, 'power-out']),
      low: curve([Math.max(0, s - 0.5), 1], [s, 0, 'smooth', -BASS_AHEAD / 2]),
      mid: curve([s - lead, 1], [s, 0.85, 'smooth'], [leave, 0.75], [n, 0.4]),
      high: curve([leave, 1], [n, 0.5]),
    },
  }
}

/** Where a loop (see [Transition.loop]) is, [i] steps after it began; without one, just there. */
export const looped = (i: number, loop = 0) => (loop === 0 ? i : (i % Math.abs(loop)) + Math.min(0, loop))

/**
 * Which stretch of the outgoing song each beat of the mix plays, as pairs of offsets in mix beats from [outBeat]: one after
 * the other, except when it goes round a loop.
 */
export function outPattern({ beats, swap, loop }: Transition): [mixFrom: number, mixTo: number, sourceFrom: number][] {
  return Array.from({ length: beats }, (_, i) => [i, i + 1, i < swap ? i : swap + looped(i - swap, loop)])
}
