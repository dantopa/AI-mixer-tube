import { LEVEL_RATE, type Levels } from './levels.ts'
import { MEL_BANDS, MEL_FPS } from './mel.ts'
import type { Grid } from './refine.ts'
import type { Chroma } from './tonality.ts'

/** What happens in each bar of a song: the vocabulary the phrase detector and the mix planner think in. */
export interface Bars {
  count: number
  /** Seconds where each bar starts; one more entry than bars, the last is where the last bar ends. */
  start: Float64Array
  /** Index of each bar's first beat in the grid. */
  beat: Int32Array
  /** Level (dB, RMS) of the bass, the middle and the top. */
  low: Float32Array
  mid: Float32Array
  high: Float32Array
  /** Low band in the last quarter of the bar before, against the first quarter of this one (dB): the bass coming back. */
  lowStep: Float32Array
  highStep: Float32Array
  /** 12 pitch classes per bar. */
  chroma: Float32Array
  /** [TIMBRE] numbers per bar describing the colour of the sound. */
  timbre: Float32Array
}

export const TIMBRE = 16

const dB = (x: number) => 20 * Math.log10(Math.max(x, 1e-4))

export function describeBars(grid: Grid, levels: Levels, notes: Chroma, mel: { frames: number; data: Float32Array }): Bars {
  const firsts: number[] = []
  for (let i = 0; i < grid.beats.length; i++) if (grid.position[i] === 0) firsts.push(i)
  const n = Math.max(0, firsts.length - 1)
  const start = Float64Array.from(firsts, (i) => grid.beats[i])
  const mean = (x: Float32Array, from: number, to: number) => {
    const a = Math.max(0, Math.round(from * LEVEL_RATE))
    const b = Math.min(x.length, Math.max(a + 1, Math.round(to * LEVEL_RATE)))
    let sum = 0
    for (let i = a; i < b; i++) sum += x[i] * x[i]
    return dB(Math.sqrt(sum / Math.max(1, b - a)))
  }
  const level = (x: Float32Array) => Float32Array.from({ length: n }, (_, b) => mean(x, start[b], start[b + 1]))
  const step = (x: Float32Array) =>
    Float32Array.from({ length: n }, (_, b) => {
      if (b === 0) return 0
      const quarter = (start[b] - start[b - 1]) / 4
      return mean(x, start[b], start[b] + quarter) - mean(x, start[b] - quarter, start[b])
    })

  const chroma = new Float32Array(n * 12)
  const timbre = new Float32Array(n * TIMBRE)
  const bands = new Float64Array(MEL_BANDS)
  for (let b = 0; b < n; b++) {
    let sum = 0
    for (let f = Math.floor(start[b] / notes.hop + 0.5); f < Math.min(notes.frames, Math.ceil(start[b + 1] / notes.hop + 0.5)); f++) {
      if (f < 0) continue
      for (let k = 0; k < 12; k++) chroma[b * 12 + k] += notes.weight[f] * notes.data[f * 12 + k]
      sum += notes.weight[f]
    }
    if (sum > 0) for (let k = 0; k < 12; k++) chroma[b * 12 + k] /= sum

    bands.fill(0)
    const from = Math.max(0, Math.round(start[b] * MEL_FPS))
    const to = Math.min(mel.frames, Math.max(from + 1, Math.round(start[b + 1] * MEL_FPS)))
    for (let f = from; f < to; f++) for (let m = 0; m < MEL_BANDS; m++) bands[m] += mel.data[f * MEL_BANDS + m] / (to - from)
    // A cosine transform of the average spectrum: loudness-free (the 0th term is dropped), smooth, and short.
    for (let c = 0; c < TIMBRE; c++) {
      let v = 0
      for (let m = 0; m < MEL_BANDS; m++) v += bands[m] * Math.cos((Math.PI * (c + 1) * (m + 0.5)) / MEL_BANDS)
      timbre[b * TIMBRE + c] = v / MEL_BANDS
    }
  }
  return {
    count: n,
    start,
    beat: Int32Array.from(firsts),
    low: level(levels.low),
    mid: level(levels.mid),
    high: level(levels.high),
    lowStep: step(levels.low),
    highStep: step(levels.high),
    chroma,
    timbre,
  }
}
