import { FFT, hann } from '../dsp/fft.ts'
import { MEL_RATE } from './mel.ts'

/** Notes over time: one 12-bin pitch-class profile per frame, each summing to 1 (or 0 where there is only noise). */
export interface Chroma {
  /** Seconds between frames. */
  hop: number
  frames: number
  data: Float32Array
  /** How much tonal energy each frame carries, for weighting averages. */
  weight: Float32Array
}

const N = 8192
const HOP = 4096
const LOWEST_HZ = 65
const HIGHEST_HZ = 2100

/**
 * Pitch classes from spectral peaks rather than from every bin: drums spread over the whole spectrum and would fill all
 * twelve classes, while a note is a narrow peak. The song's own tuning (records are often a few cents off, and sped-up
 * cumbias a quarter tone) is measured first and taken out.
 */
export function chroma(mono: Float32Array): Chroma {
  const frames = Math.max(1, Math.ceil((mono.length - N / 2) / HOP))
  const fft = new FFT(N)
  const win = hann(N)
  const re = new Float32Array(N)
  const im = new Float32Array(N)
  const mag = new Float32Array(N / 2)
  const first = Math.floor((LOWEST_HZ * N) / MEL_RATE)
  const last = Math.ceil((HIGHEST_HZ * N) / MEL_RATE)
  const found: { frame: number; pitch: number; strength: number }[] = []
  for (let f = 0; f < frames; f += 2) {
    for (const [lane, buf] of [re, im].entries()) {
      const start = (f + lane) * HOP - N / 2
      for (let i = 0; i < N; i++) buf[i] = (mono[start + i] ?? 0) * win[i]
    }
    fft.forward(re, im)
    for (let lane = 0; lane < 2 && f + lane < frames; lane++) {
      for (let k = first - 9; k <= last + 9; k++) {
        const c = N - k
        const a = lane === 0 ? re[k] + re[c] : im[k] + im[c]
        const b = lane === 0 ? im[k] - im[c] : re[c] - re[k]
        mag[k] = 0.5 * Math.sqrt(a * a + b * b)
      }
      for (let k = first; k <= last; k++) {
        const m = mag[k]
        if (m <= mag[k - 1] || m < mag[k + 1] || m < 0.02) continue
        const floor = (mag[k - 9] + mag[k - 7] + mag[k - 5] + mag[k + 5] + mag[k + 7] + mag[k + 9]) / 6
        if (m < 2.5 * floor) continue
        const l = Math.log(mag[k - 1] + 1e-9)
        const r = Math.log(mag[k + 1] + 1e-9)
        const d = (0.5 * (l - r)) / (l - 2 * Math.log(m) + r)
        const hz = ((k + (Math.abs(d) < 1 ? d : 0)) * MEL_RATE) / N
        found.push({ frame: f + lane, pitch: 69 + 12 * Math.log2(hz / 440), strength: Math.sqrt(m - floor) })
      }
    }
  }

  let x = 0
  let y = 0
  for (const p of found) {
    const a = 2 * Math.PI * (p.pitch - Math.round(p.pitch))
    x += p.strength * Math.cos(a)
    y += p.strength * Math.sin(a)
  }
  const tuning = found.length ? Math.atan2(y, x) / (2 * Math.PI) : 0

  const data = new Float32Array(frames * 12)
  const weight = new Float32Array(frames)
  for (const p of found) {
    const pitch = p.pitch - tuning
    const near = Math.round(pitch)
    const v = p.strength * Math.exp(-0.5 * ((pitch - near) / 0.22) ** 2)
    data[p.frame * 12 + (((near % 12) + 12) % 12)] += v
    weight[p.frame] += v
  }
  for (let f = 0; f < frames; f++) {
    if (weight[f] <= 0) continue
    for (let c = 0; c < 12; c++) data[f * 12 + c] /= weight[f]
  }
  return { hop: HOP / MEL_RATE, frames, data, weight }
}

/** Average profile of [from, to) seconds, weighted by tonal energy; null when nothing there has a pitch. */
export function profile(c: Chroma, from: number, to: number): Float64Array | null {
  const a = Math.max(0, Math.round(from / c.hop))
  const b = Math.min(c.frames, Math.max(a + 1, Math.round(to / c.hop)))
  const out = new Float64Array(12)
  let sum = 0
  for (let f = a; f < b; f++) {
    for (let k = 0; k < 12; k++) out[k] += c.weight[f] * c.data[f * 12 + k]
    sum += c.weight[f]
  }
  if (sum <= 1e-6) return null
  for (let k = 0; k < 12; k++) out[k] /= sum
  return out
}

export interface Key {
  /** Pitch class of the tonic, 0 = C. */
  tonic: number
  minor: boolean
  /** 0..1: how far ahead of the runner-up the winner is. */
  confidence: number
}

const NOTES = ['Do', 'Do♯', 'Re', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si']

export const keyName = (k: Key) => `${NOTES[k.tonic]} ${k.minor ? 'menor' : 'mayor'}`

/** The wheel DJs read: neighbours in number, or the same number, mix. 8A = A minor, 8B = C major. */
export function camelot(k: Key): string {
  const major = k.minor ? (k.tonic + 3) % 12 : k.tonic
  return `${((major * 7 + 7) % 12) + 1}${k.minor ? 'A' : 'B'}`
}

// Profiles fitted on dance music (Faraldo et al., "Key estimation in electronic dance music", 2016): in minor the flat
// seventh and the fifth weigh more than in the classical ones, which is also how cumbia is written.
const MAJOR = [1.0, 0.2875, 0.502, 0.4048, 0.605, 0.5614, 0.3205, 0.7966, 0.3159, 0.4506, 0.4202, 0.3889]
const MINOR = [1.0, 0.3096, 0.4415, 0.5827, 0.3262, 0.4948, 0.2889, 0.7804, 0.4328, 0.2903, 0.5331, 0.3217]

export function findKey(c: Chroma): Key | null {
  const p = profile(c, 0, c.frames * c.hop)
  if (!p) return null
  const scores: { tonic: number; minor: boolean; score: number }[] = []
  for (const [minor, template] of [
    [false, MAJOR],
    [true, MINOR],
  ] as const) {
    for (let tonic = 0; tonic < 12; tonic++) scores.push({ tonic, minor, score: correlation(p, template, tonic) })
  }
  scores.sort((a, b) => b.score - a.score)
  const [best, next] = scores
  return {
    tonic: best.tonic,
    minor: best.minor,
    confidence: Math.max(0, Math.min(1, (best.score - next.score) * 6 + Math.max(0, best.score - 0.6))),
  }
}

function correlation(p: Float64Array, template: number[], shift: number): number {
  let mp = 0
  let mt = 0
  for (let i = 0; i < 12; i++) {
    mp += p[i] / 12
    mt += template[i] / 12
  }
  let num = 0
  let dp = 0
  let dt = 0
  for (let i = 0; i < 12; i++) {
    const a = p[(i + shift) % 12] - mp
    const b = template[i] - mt
    num += a * b
    dp += a * a
    dt += b * b
  }
  return dp * dt > 0 ? num / Math.sqrt(dp * dt) : 0
}

// Tonal Interval Vectors (Bernardes et al., 2016): a 12-point Fourier transform of the profile, weighted by how much each
// interval matters to the ear. The longer the vector, the more consonant the sound.
const WEIGHTS = [3, 8, 11.5, 15, 14.5, 7.5]
const FULL = Math.hypot(...WEIGHTS)

/** A profile as six weighted complex numbers. Vectors of two sounds add up to the vector of their mix. */
export type IntervalVector = Float64Array

export function intervals(profile: ArrayLike<number>): IntervalVector {
  const v = new Float64Array(12)
  for (let k = 0; k < 6; k++) {
    for (let n = 0; n < 12; n++) {
      v[2 * k] += WEIGHTS[k] * profile[n] * Math.cos((2 * Math.PI * (k + 1) * n) / 12)
      v[2 * k + 1] -= WEIGHTS[k] * profile[n] * Math.sin((2 * Math.PI * (k + 1) * n) / 12)
    }
  }
  return v
}

/**
 * How much worse two passages sound together than apart: 0 = as one song, 0.025 = one fifth away, 0.07 and up = a clash.
 * Judged on the bars that will actually overlap, not on the songs' keys: songs modulate, and a drum break (whose vector is
 * short) fits with anything. Thresholds measured on 178 songs in the Android project.
 */
export function clash(a: IntervalVector | null, b: IntervalVector | null): number {
  if (!a || !b) return 0
  let mix = 0
  let one = 0
  let two = 0
  for (let i = 0; i < 12; i++) {
    mix += (0.5 * (a[i] + b[i])) ** 2
    one += a[i] * a[i]
    two += b[i] * b[i]
  }
  return Math.max(0, (0.5 * (Math.sqrt(one) + Math.sqrt(two)) - Math.sqrt(mix)) / FULL)
}

export const CLASH = { fine: 0.025, bad: 0.07 }
