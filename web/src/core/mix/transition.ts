import { SAMPLE_RATE } from '../audio.ts'
import { Curve, type Point, type Shape } from '../engine/curve.ts'
import { OPEN, type EchoSettings, type Knobs } from '../engine/timeline.ts'

/**
 * The ways this DJ takes a crowd from one song to the next.
 *
 *  - blend: the new song sneaks in without its bass, the basses change hands on the 1, the old one melts away on top.
 *  - drop:  the old song holds until the last bar, thins out, and the new one lands whole on the 1.
 *  - wash:  the old song is swept up a high-pass filter while the new one takes the floor under it.
 *  - roll:  the last bar is cut in half, and in half again, and the new song lands on the 1.
 *  - echo:  the old song is cut on the 1 and rings on under the new one. The way out when the tempos do not meet.
 */
export type Style = 'blend' | 'drop' | 'wash' | 'roll' | 'echo'

export const STYLES: readonly Style[] = ['blend', 'drop', 'wash', 'roll', 'echo']

/** One planned change of song. Beats are indices into each song's own grid. */
export interface Transition {
  style: Style
  /** Beat of the outgoing song on which the mix starts. */
  outBeat: number
  /** Beat of the incoming song that falls on it. */
  inBeat: number
  /** How many beats the two play together (0 for an echo). */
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
  echo?: EchoSettings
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
  const bassIn = curve([Math.max(0, s - 0.25), 0], [s, 1, 'smooth', -BASS_AHEAD])
  const bassOut = curve([Math.max(0, s - 0.5), 1], [s, 0, 'smooth', -BASS_AHEAD / 2])

  switch (t.style) {
    case 'blend': {
      const lead = Math.min(4, s / 2)
      const leave = Math.max(1, Math.min(8, (n - s) * 0.75))
      return {
        in: {
          fader: curve([0, 0], [Math.max(1, s * 0.75), 1, 'power-in']),
          low: bassIn,
          // The lead of the new song stays back until it is its turn.
          mid: curve([0, 0.35], [s - lead, 0.55], [s, 1, 'smooth']),
          high: Curve.flat(1),
        },
        out: {
          fader: curve([s, 1], [n, 0, 'power-out']),
          low: bassOut,
          mid: curve([s - lead, 1], [s, 0.6, 'smooth'], [s + leave, 0, 'smooth']),
          high: curve([s, 1], [n, 0.3]),
        },
      }
    }
    case 'drop': {
      // Everything on the last beat of the mix: the swap is the landing.
      const thin = Math.min(t.perBar, n)
      return {
        in: {
          fader: curve([0, 0], [Math.max(0, n - thin), 0], [n, 0.45, 'power-in', -BASS_AHEAD], [n, 1, 'line', -BASS_AHEAD / 2]),
          low: curve([n, 0, 'line', -2 * BASS_AHEAD], [n, 1, 'line', -BASS_AHEAD]),
          mid: curve([n, 0.3, 'line', -2 * BASS_AHEAD], [n, 1, 'line', -BASS_AHEAD]),
        },
        out: {
          fader: curve([n, 1, 'line', -400], [n, 0, 'line', -80]),
          highpass: curve([n - thin, OPEN.highpass], [n - thin + 0.01, 60], [n, 900, 'octaves']),
          send: curve([n - 1, 0], [n - 0.9, 0.6], [n, 0.6, 'line', -400], [n, 0, 'line', -80]),
        },
        echo: { delay: clock.beatFrames(n - 1) * 0.75, feedback: 0.45, until: clock.frame(n) + 4 * clock.beatFrames(n - 1) },
      }
    }
    case 'wash':
      return {
        in: { fader: curve([0, 0], [Math.max(1, s * 0.6), 1, 'power-in']), low: bassIn, mid: curve([0, 0.5], [s, 1, 'smooth']) },
        out: {
          fader: curve([s, 1], [n, 0, 'power-out']),
          highpass: curve(
            [Math.max(0, s - t.perBar), OPEN.highpass],
            [Math.max(0, s - t.perBar) + 0.01, 40],
            [s, 320, 'octaves'],
            [n, 4200, 'octaves'],
          ),
        },
      }
    case 'roll':
      return {
        in: { fader: curve([n, 0, 'line', -2 * BASS_AHEAD], [n, 1, 'line', -BASS_AHEAD]) },
        out: {
          fader: curve([n, 1, 'line', -400], [n, 0, 'line', -80]),
          highpass: curve([Math.max(0, n - t.perBar), OPEN.highpass], [Math.max(0, n - t.perBar) + 0.01, 60], [n, 1400, 'octaves']),
        },
      }
    case 'echo': {
      const beat = clock.beatFrames(0)
      return {
        in: { fader: curve([0, 1]) },
        out: {
          fader: curve([0, 1, 'line', -400], [0, 0, 'line', -80]),
          send: curve([-1, 0], [-0.9, 0.8], [0, 0.8, 'line', -400], [0, 0, 'line', -80]),
        },
        echo: { delay: beat * 0.75, feedback: 0.5, until: clock.frame(0) + 5 * beat },
      }
    }
  }
}

/**
 * Which stretch of the outgoing song each beat of the mix plays, as pairs of offsets in mix beats from [outBeat]. Plain
 * playing except in a roll, whose last bar repeats its own first beats, shorter each time.
 */
export function outPattern(t: Transition): [mixFrom: number, mixTo: number, sourceFrom: number][] {
  const plain = Array.from({ length: t.beats }, (_, i): [number, number, number] => [i, i + 1, i])
  if (t.style !== 'roll' || t.beats < t.perBar) return plain
  const bar = t.beats - t.perBar
  // The bar goes as it is up to its last two beats; those are its first beat again, whole, in half, and in quarters.
  const [last, end] = [t.beats - 1, t.beats]
  return [
    ...plain.slice(0, end - 2),
    [end - 2, last, bar],
    [last, last + 0.5, bar],
    [last + 0.5, last + 0.75, bar],
    [last + 0.75, end, bar],
  ]
}
