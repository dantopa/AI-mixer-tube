import { FFT, hann } from '../dsp/fft.ts'

/**
 * The input picture of the Beat This! network (Foscarin, Schlueter & Widmer, ISMIR 2024), matched to its
 * `LogMelSpect`: 22 050 Hz mono, 1024-point Hann frames every 441 samples (50 per second, centred, reflected at the
 * edges), 128 Slaney mel bands from 30 Hz to 11 kHz, `log1p(1000 x)`.
 */
export const MEL_RATE = 22_050
export const MEL_HOP = 441
export const MEL_BANDS = 128
export const MEL_FPS = MEL_RATE / MEL_HOP

const N_FFT = 1024
const BINS = N_FFT / 2 + 1

const hzToMel = (hz: number) => (hz >= 1000 ? 15 + (Math.log(hz / 1000) * 27) / Math.log(6.4) : (hz * 3) / 200)
const melToHz = (mel: number) => (mel >= 15 ? 1000 * Math.exp(((mel - 15) * Math.log(6.4)) / 27) : (mel * 200) / 3)

interface Band {
  first: number
  weights: Float64Array
}

function filterBank(): Band[] {
  const lo = hzToMel(30)
  const hi = hzToMel(11_000)
  const edge = Array.from({ length: MEL_BANDS + 2 }, (_, i) => melToHz(lo + ((hi - lo) * i) / (MEL_BANDS + 1)))
  return Array.from({ length: MEL_BANDS }, (_, m) => {
    const weights: number[] = []
    let first = -1
    for (let k = 0; k < BINS; k++) {
      const hz = (k * MEL_RATE) / N_FFT
      const w = Math.min((hz - edge[m]) / (edge[m + 1] - edge[m]), (edge[m + 2] - hz) / (edge[m + 2] - edge[m + 1]))
      if (w > 0) {
        if (first < 0) first = k
        weights.push(w)
      }
    }
    return { first: Math.max(first, 0), weights: Float64Array.from(weights) }
  })
}

let bank: Band[] | undefined

/** Frame-major log-mel picture: `frames * MEL_BANDS` values. */
export function logMel(mono: Float32Array): { frames: number; data: Float32Array } {
  bank ??= filterBank()
  const n = mono.length
  const frames = 1 + Math.floor(n / MEL_HOP)
  const data = new Float32Array(frames * MEL_BANDS)
  const fft = new FFT(N_FFT)
  const win = hann(N_FFT)
  const re = new Float32Array(N_FFT)
  const im = new Float32Array(N_FFT)
  const half = N_FFT / 2
  const reflect = (i: number) => {
    if (i < 0) i = -i
    if (i >= n) i = 2 * (n - 1) - i
    return mono[Math.min(n - 1, Math.max(0, i))]
  }
  // Two real frames per complex transform.
  for (let f = 0; f < frames; f += 2) {
    for (let lane = 0; lane < 2; lane++) {
      const buf = lane === 0 ? re : im
      const start = (f + lane) * MEL_HOP - half
      if (f + lane >= frames) buf.fill(0)
      else if (start >= 0 && start + N_FFT <= n) for (let i = 0; i < N_FFT; i++) buf[i] = mono[start + i] * win[i]
      else for (let i = 0; i < N_FFT; i++) buf[i] = reflect(start + i) * win[i]
    }
    fft.forward(re, im)
    for (let lane = 0; lane < 2 && f + lane < frames; lane++) {
      const base = (f + lane) * MEL_BANDS
      for (let m = 0; m < MEL_BANDS; m++) {
        const { first, weights } = bank[m]
        let sum = 0
        for (let j = 0; j < weights.length; j++) {
          const k = first + j
          const c = (N_FFT - k) & (N_FFT - 1)
          const a = lane === 0 ? 0.5 * (re[k] + re[c]) : 0.5 * (im[k] + im[c])
          const b = lane === 0 ? 0.5 * (im[k] - im[c]) : 0.5 * (re[c] - re[k])
          sum += weights[j] * Math.sqrt(a * a + b * b)
        }
        data[base + m] = Math.log1p((1000 * sum) / 32) // 32 = sqrt(N_FFT)
      }
    }
  }
  return { frames, data }
}
