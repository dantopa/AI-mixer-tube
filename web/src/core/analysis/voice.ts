import { FFT, hann } from '../dsp/fft.ts'
import { MEL_RATE } from './mel.ts'

/**
 * Where somebody sings. A network made to take the voice out of a record (Spleeter, Deezer, 2019) says how much of every
 * instant is voice; what it takes out is not listened to, only weighed.
 *
 * Its picture of the sound: 4096-point Hann frames every 1024 samples of 44.1 kHz, the lower 1024 bins, 512 frames (12 s)
 * at a time. On the half-rate mono the rest of the analysis uses, that is the same picture with half of everything.
 */
export const VOICE_FRAMES = 512
export const VOICE_BINS = 1024
const SIZE = 2048
const HOP = 512
/** Columns per second. */
export const VOICE_RATE = MEL_RATE / HOP

/** Takes `VOICE_FRAMES * VOICE_BINS` magnitudes and gives those of the voice. */
export type VoiceNet = (picture: Float32Array) => Promise<Float32Array>

/** Stretches with somebody singing: starts and ends by turns, seconds. */
export type Voice = Float64Array<ArrayBuffer>

/** Seconds looked at around an instant. */
const LOOK = 0.45
/** Bins where voices live (215 Hz to 5 kHz): against the whole sound, a big kick would hide them. */
const FROM = 20
const TO = 470
/**
 * How much voice there has to be against everything that sounds there (dB): this much in any song, and not much less than
 * when that song is surely being sung, since trumpets and synths also look a bit like a voice. Tuned against what a network
 * ten times bigger hears (Demucs) in 18 songs: they agree on 88 % of the time, and on 90 to 100 % in most sung cumbia.
 */
const OVER_ALL = -11
const UNDER_SURE = 8
/** And how loud, against its own usual level in the song (dB). */
const OVER_ITSELF = -22
/** A breath is part of the singing; a shout is not singing (seconds). */
const BREATH = 1.2
const SHOUT = 0.7

export async function findVoice(net: VoiceNet, mono: Float32Array, onProgress?: (share: number) => void): Promise<Voice> {
  const frames = 1 + Math.floor(mono.length / HOP)
  const sung = new Float32Array(frames)
  const all = new Float32Array(frames)
  const picture = new Float32Array(VOICE_FRAMES * VOICE_BINS)
  for (let from = 0; from < frames; from += VOICE_FRAMES) {
    draw(mono, from, picture)
    const voice = await net(picture)
    for (let f = 0; f < VOICE_FRAMES && from + f < frames; f++) {
      const row = f * VOICE_BINS
      for (let k = row + FROM; k < row + TO; k++) {
        sung[from + f] += voice[k] * voice[k]
        all[from + f] += picture[k] * picture[k]
      }
    }
    onProgress?.(Math.min(1, (from + VOICE_FRAMES) / frames))
  }
  return spansOf(sung, all)
}

/** From how much voice and how much sound there is in each column, to who sings when. */
export function spansOf(sung: Float32Array, all: Float32Array): Voice {
  const look = Math.round((LOOK * VOICE_RATE) / 2)
  const v = around(sung, look)
  const a = around(all, look)
  const usual = quantile(v, 0.95)
  // Quiet tails say nothing about how the song is sung.
  const full = quantile(a, 0.95) * 10 ** -2.5
  const sure = quantile(
    v.map((x, f) => x / (a[f] + 1e-9)).filter((_, f) => a[f] > full),
    0.9,
  )
  const overAll = Math.max(10 ** (OVER_ALL / 10), sure * 10 ** (-UNDER_SURE / 10))
  const overItself = usual * 10 ** (OVER_ITSELF / 10)
  const spans: [number, number][] = []
  for (let f = 0; f < v.length; f++) {
    if (!(v[f] > overAll * a[f] && v[f] > overItself && v[f] > 1e-3)) continue
    const t = f / VOICE_RATE
    const last = spans.at(-1)
    if (last && t - last[1] <= BREATH) last[1] = t + 1 / VOICE_RATE
    else spans.push([t, t + 1 / VOICE_RATE])
  }
  return Float64Array.from(spans.filter(([from, to]) => to - from >= SHOUT).flat())
}

/** How much of the stretch between two seconds is sung, 0..1. */
export function sungBetween(voice: Voice, from: number, to: number): number {
  let sum = 0
  for (let i = 0; i < voice.length && voice[i] < to; i += 2) sum += Math.max(0, Math.min(to, voice[i + 1]) - Math.max(from, voice[i]))
  return to > from ? sum / (to - from) : 0
}

const quantile = (x: Float32Array, p: number) => Float32Array.from(x).sort()[Math.floor(p * (x.length - 1))] ?? 0

/** Mean over [look] columns at each side. */
function around(x: Float32Array, look: number): Float32Array {
  const out = new Float32Array(x.length)
  const sums = new Float64Array(x.length + 1)
  for (let i = 0; i < x.length; i++) sums[i + 1] = sums[i] + x[i]
  for (let i = 0; i < x.length; i++) {
    const from = Math.max(0, i - look)
    const to = Math.min(x.length, i + look + 1)
    out[i] = (sums[to] - sums[from]) / (to - from)
  }
  return out
}

let fft: FFT | undefined
let window: Float32Array | undefined

function draw(mono: Float32Array, first: number, picture: Float32Array): void {
  fft ??= new FFT(SIZE)
  // Half the samples make half the sum: the network expects it whole.
  window ??= hann(SIZE).map((w) => 2 * w)
  const re = new Float32Array(SIZE)
  const im = new Float32Array(SIZE)
  // Two real frames per complex transform.
  for (let f = 0; f < VOICE_FRAMES; f += 2) {
    for (const [lane, x] of [re, im].entries()) {
      const start = (first + f + lane) * HOP - SIZE / 2
      for (let i = 0; i < SIZE; i++) x[i] = (mono[start + i] ?? 0) * window[i]
    }
    fft.forward(re, im)
    const a = f * VOICE_BINS
    const b = a + VOICE_BINS
    for (let k = 0; k < VOICE_BINS; k++) {
      const c = (SIZE - k) & (SIZE - 1)
      picture[a + k] = 0.5 * Math.hypot(re[k] + re[c], im[k] - im[c])
      picture[b + k] = 0.5 * Math.hypot(im[k] + im[c], re[c] - re[k])
    }
  }
}
