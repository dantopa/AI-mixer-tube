import type { Analysis } from '../analysis/analyze.ts'
import { LEVEL_RATE } from '../analysis/levels.ts'
import { beatTime } from './set.ts'
import type { Transition } from './transition.ts'

/** Farthest (columns of 3.3 ms) the ear is allowed to move a song: beyond this the grids would be wrong, not the hands. */
const REACH = 5
/** How far around it looks to know what "matching by chance" is worth here. */
const FIELD = 24
const PER_BEAT = 128

/**
 * The last millimetre. Both grids sit on the hits of their own song, but one drummer lays the guiro a hair behind the beat
 * and the other on top of it. This slides one song against the other a few milliseconds and keeps the shift at which their
 * audible hits fall together best. Returns seconds for [Transition.nudge], 0 when the two rhythms give no clear answer.
 */
export function fineNudge(out: Analysis, inc: Analysis, t: Transition): number {
  if (t.beats < 8) return 0
  const beat = (beatTime(out, t.outBeat + t.beats * t.outStep) - beatTime(out, t.outBeat)) / t.beats
  const a = new Float32Array(t.beats * PER_BEAT)
  for (let i = 0; i < a.length; i++) a[i] = heard(out, beatTime(out, t.outBeat + (i / PER_BEAT) * t.outStep))
  const score = new Float64Array(2 * FIELD + 1)
  for (let lag = -FIELD; lag <= FIELD; lag++) {
    // A positive lag reads the incoming song later: its hits come forward.
    const shift = (lag / LEVEL_RATE / beat) * t.inStep
    let sum = 0
    let own = 0
    for (let i = 0; i < a.length; i++) {
      const b = heard(inc, beatTime(inc, t.inBeat + (i / PER_BEAT) * t.inStep + shift))
      sum += a[i] * b
      own += b * b
    }
    score[lag + FIELD] = own > 0 ? sum / Math.sqrt(own) : 0
  }
  let top = FIELD
  for (let k = FIELD - REACH; k <= FIELD + REACH; k++) if (score[k] > score[top]) top = k
  const chance = [...score].sort((x, y) => x - y)[FIELD]
  if (score[top] < 1.25 * chance || Math.abs(top - FIELD) === REACH) return 0
  const d = score[top - 1] - 2 * score[top] + score[top + 1]
  const vertex = d < 0 ? (0.5 * (score[top - 1] - score[top + 1])) / d : 0
  return (top - FIELD + vertex) / LEVEL_RATE
}

function heard(a: Analysis, time: number): number {
  const p = time * LEVEL_RATE
  const i = Math.floor(p)
  if (i < 0 || i + 1 >= a.hits.length) return 0
  return a.hits[i] + (a.hits[i + 1] - a.hits[i]) * (p - i)
}
