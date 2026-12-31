import { SAMPLE_RATE, type Pcm } from '../audio.ts'
import { filter, highpass, kWeighting, lowpass } from '../dsp/biquad.ts'

/** Columns per second of the level curves: fine enough to draw and to place a kick, coarse enough to keep for every song. */
export const LEVEL_RATE = 300
const COLUMN = SAMPLE_RATE / LEVEL_RATE

/** Band edges (Hz): the kick and the bass / the voices and the melody / the hats and the guiro. */
export const LOW_HZ = 160
export const HIGH_HZ = 3000

/** RMS level of each band, one value per column. */
export interface Levels {
  low: Float32Array
  mid: Float32Array
  high: Float32Array
}

export function bandLevels(pcm: Pcm): Levels {
  const n = pcm.left.length
  const mono = new Float32Array(n)
  for (let i = 0; i < n; i++) mono[i] = 0.5 * (pcm.left[i] + pcm.right[i])
  const lp = lowpass(LOW_HZ, SAMPLE_RATE)
  const hp = highpass(HIGH_HZ, SAMPLE_RATE)
  const work = new Float32Array(n)
  const low = columns(filter(filter(mono, lp, work), lp, work))
  const high = columns(filter(filter(mono, hp, work), hp, work))
  const lp2 = lowpass(HIGH_HZ, SAMPLE_RATE)
  const hp2 = highpass(LOW_HZ, SAMPLE_RATE)
  const mid = columns(filter(filter(filter(filter(mono, lp2, work), lp2, work), hp2, work), hp2, work))
  return { low, mid, high }
}

function columns(x: Float32Array): Float32Array {
  const out = new Float32Array(Math.ceil(x.length / COLUMN))
  for (let c = 0; c < out.length; c++) {
    const from = c * COLUMN
    const to = Math.min(x.length, from + COLUMN)
    let sum = 0
    for (let i = from; i < to; i++) sum += x[i] * x[i]
    out[c] = Math.sqrt(sum / Math.max(1, to - from))
  }
  return out
}

export interface Loudness {
  /** Integrated loudness (LUFS, ITU-R BS.1770-4 with both gates). -70 for silence. */
  integrated: number
  /** Largest sample, linear. */
  peak: number
}

export function loudness(pcm: Pcm): Loudness {
  const [shelf, rlb] = kWeighting(SAMPLE_RATE)
  const n = pcm.left.length
  const step = SAMPLE_RATE / 10
  const steps = Math.floor(n / step)
  const power = new Float64Array(steps)
  const work = new Float32Array(n)
  let peak = 0
  for (const x of [pcm.left, pcm.right]) {
    for (let i = 0; i < n; i++) {
      const a = Math.abs(x[i])
      if (a > peak) peak = a
    }
    filter(filter(x, shelf, work), rlb, work)
    for (let s = 0; s < steps; s++) {
      let sum = 0
      for (let i = s * step; i < (s + 1) * step; i++) sum += work[i] * work[i]
      power[s] += sum / step
    }
  }
  // 400 ms blocks every 100 ms.
  const blocks: number[] = []
  for (let s = 0; s + 4 <= steps; s++) blocks.push((power[s] + power[s + 1] + power[s + 2] + power[s + 3]) / 4)
  const lufs = (p: number) => -0.691 + 10 * Math.log10(p)
  const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length
  const loud = blocks.filter((p) => p > 0 && lufs(p) > -70)
  if (loud.length === 0) return { integrated: -70, peak }
  const gate = lufs(mean(loud)) - 10
  return { integrated: lufs(mean(loud.filter((p) => lufs(p) > gate))), peak }
}
