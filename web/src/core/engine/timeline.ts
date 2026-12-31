import type { Curve } from './curve.ts'

/**
 * A set as the renderer sees it: songs laid on one timeline of frames, each a chain of straight stretches (set frames to
 * source frames), with its mixer knobs as curves over the same frames. It is a pure description: the same one plays live,
 * is searched, previewed, judged and exported.
 */
export interface SetTimeline {
  clips: Clip[]
  /** Frames. */
  length: number
}

export interface Clip {
  /** Which recording; the renderer asks for its samples by this name. */
  track: string
  /** First and last frame (exclusive) at which it can be heard. */
  start: number
  end: number
  /** Contiguous and in order, covering [start, end). */
  segments: Segment[]
  /** Level match, linear. */
  gain: number
  knobs: Knobs
  /** Echo on this clip's send, when it uses one. */
  echo?: EchoSettings
}

/** [at, at + length) of the set plays [from, from + span) of the source: `span / length` is the speed. */
export interface Segment {
  at: number
  length: number
  from: number
  span: number
}

export interface Knobs {
  fader: Curve
  /** Three-band isolator, 0 = the band is gone. */
  low: Curve
  mid: Curve
  high: Curve
  /** Filter sweep, Hz. [OPEN] = off. */
  highpass: Curve
  lowpass: Curve
  /** Share of the clip sent to the echo. */
  send: Curve
}

export const OPEN = { highpass: 20, lowpass: 20_000 } as const

/** How much of the bass, the middle and the top gets through a set of knobs at a frame, fader included. */
export function bandGains(k: Partial<Knobs>, at: number): [low: number, mid: number, high: number] {
  const fader = k.fader?.value(at) ?? 1
  const hp = k.highpass?.value(at) ?? OPEN.highpass
  const through = (hz: number) => (hp <= OPEN.highpass ? 1 : 1 / Math.sqrt(1 + (hp / hz) ** 8))
  return [
    fader * (k.low?.value(at) ?? 1) * through(80),
    fader * (k.mid?.value(at) ?? 1) * through(700),
    fader * (k.high?.value(at) ?? 1) * through(6000),
  ]
}

export interface EchoSettings {
  /** Frames between repeats. */
  delay: number
  /** Level of each repeat against the one before. */
  feedback: number
  /** Frame at which the tail is cut for good. */
  until: number
}

/** Source frame heard at set frame [at]. Finds its segment from a hint, since callers move forward. */
export class SourceMap {
  private i = 0
  private readonly segments: Segment[]

  constructor(segments: Segment[]) {
    this.segments = segments
  }

  segment(at: number): Segment {
    const s = this.segments
    if (at < s[this.i].at) this.i = 0
    while (this.i + 1 < s.length && s[this.i + 1].at <= at) this.i++
    return s[this.i]
  }

  source(at: number): number {
    const s = this.segment(at)
    return s.from + ((at - s.at) * s.span) / s.length
  }
}
