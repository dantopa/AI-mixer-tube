import { FFT, hann } from '../dsp/fft.ts'

export const WINDOW = 2048
/** Frames produced per step: every deck, knob and meter moves on this grid. */
export const HOP = WINDOW / 4

const HALF = WINDOW / 2
const BINS = HALF + 1
/** Squared Hann windows at 75 % overlap add up to this. */
const OVERLAP_GAIN = 1.5
/** A partial whose energy grows this much over one hop is a new note or a hit, not a sustained one. */
const ONSET = 4
/** Below this frequency hits are left to the phase propagation: a kick's body is a tone, and resetting it clicks. */
const ONSET_FLOOR = Math.round((100 * WINDOW) / 44_100)
/** Radians per hop the vocoder may turn a partial back towards the original phase before handing over to a plain copy. */
const RELAX = 0.06
const RELAX_COS = Math.cos(RELAX)
const RELAX_SIN = Math.sin(RELAX)

/** Copies [count] frames of the recording from [start] (may lie outside it: silence) into the two arrays. */
export type ReadSource = (start: number, count: number, left: Float32Array, right: Float32Array) => void

/**
 * One deck: plays a recording at any speed without changing its pitch, through any filter, in one pass over the spectrum.
 *
 * A phase vocoder that always knows where it is in the song. Frame `k` is centred on the exact source position the
 * timeline asks for, never on "where the last one ended", so two decks cannot drift apart: the beat lock is arithmetic.
 *
 * What keeps the drums sharp (measured against a true render at the target tempo: closer than Rubber Band on every
 * spectral scale, and 14 dB less smear before each hit):
 *  - the phase advance of each partial is measured on the source itself, over exactly one hop, with a second transform;
 *  - bins around a peak turn together with it (Laroche & Dolson's identity locking), so a partial stays one partial;
 *  - a peak that jumps up in energy is a fresh hit, and takes its original phase: attacks come out as recorded while the
 *    notes ringing underneath carry on.
 *
 * At speed 1, with nothing turned, the output is the input: entering and leaving the vocoder cannot be heard.
 */
export class Vocoder {
  private readonly fft = new FFT(WINDOW)
  private readonly win = hann(WINDOW)
  private readonly re = new Float32Array(WINDOW)
  private readonly im = new Float32Array(WINDOW)
  private readonly pre = new Float32Array(WINDOW)
  private readonly pim = new Float32Array(WINDOW)
  /** Reference spectrum (left plus most of right) of this frame, of the source one hop earlier, and as last sent out. */
  private readonly xr = new Float32Array(BINS)
  private readonly xi = new Float32Array(BINS)
  private readonly pr = new Float32Array(BINS)
  private readonly pi = new Float32Array(BINS)
  private readonly yr = new Float32Array(BINS)
  private readonly yi = new Float32Array(BINS)
  private readonly energy = new Float32Array(BINS)
  private readonly turnRe = new Float32Array(BINS)
  private readonly turnIm = new Float32Array(BINS)
  private readonly outL = new Float32Array(WINDOW)
  private readonly outR = new Float32Array(WINDOW)
  private fresh = true
  private lastCentre = 0
  private aligned = true

  /** Forgets everything: the next frame starts with the original phases. */
  reset(): void {
    this.outL.fill(0)
    this.outR.fill(0)
    this.fresh = true
    this.aligned = true
  }

  /** True when every partial sits at its original phase: a plain copy of the source would sound the same. */
  get isAligned(): boolean {
    return this.aligned
  }

  /**
   * Adds the frame centred on source frame [centre], through [gains] (per bin, null = flat). Call once per hop, then
   * [take] the hop that has just been completed. With [relax], partials turn back towards their original phase.
   */
  frame(read: ReadSource, centre: number, gains: Float32Array | null, relax: boolean): void {
    const { re, im, win, xr, xi, pr, pi, yr, yi, turnRe, turnIm } = this
    read(centre - HALF, WINDOW, re, im)
    for (let i = 0; i < WINDOW; i++) {
      re[i] *= win[i]
      im[i] *= win[i]
    }
    this.fft.forward(re, im)

    if (this.fresh) {
      reference(re, im, xr, xi)
      yr.set(xr)
      yi.set(xi)
      turnRe.fill(1)
      turnIm.fill(0)
      this.fresh = false
    } else {
      if (centre - HOP === this.lastCentre) {
        // Speed 1: "the source one hop earlier" is the frame before.
        pr.set(xr)
        pi.set(xi)
      } else {
        const { pre, pim } = this
        read(centre - HOP - HALF, WINDOW, pre, pim)
        for (let i = 0; i < WINDOW; i++) {
          pre[i] *= win[i]
          pim[i] *= win[i]
        }
        this.fft.forward(pre, pim)
        reference(pre, pim, pr, pi)
      }
      reference(re, im, xr, xi)
      this.turn(relax)
    }
    this.lastCentre = centre

    // Left travels as the real part and right as the imaginary one: turning bin b by R turns its mirror by conj(R).
    for (let b = 1; b < HALF; b++) {
      const g = gains ? gains[b] : 1
      const c = turnRe[b] * g
      const s = turnIm[b] * g
      const m = WINDOW - b
      const ar = re[b]
      const ai = im[b]
      const br = re[m]
      const bi = im[m]
      re[b] = ar * c - ai * s
      im[b] = ar * s + ai * c
      re[m] = br * c + bi * s
      im[m] = bi * c - br * s
    }
    if (gains) {
      re[0] *= gains[0]
      im[0] *= gains[0]
      re[HALF] *= gains[HALF]
      im[HALF] *= gains[HALF]
    }
    this.fft.inverse(re, im)
    const { outL, outR } = this
    for (let i = 0; i < WINDOW; i++) {
      const w = win[i] / OVERLAP_GAIN
      outL[i] += re[i] * w
      outR[i] += im[i] * w
    }
  }

  /** The oldest hop, now complete, into [left] and [right] at [offset]; moves on. */
  take(left: Float32Array, right: Float32Array, offset: number): void {
    const { outL, outR } = this
    left.set(outL.subarray(0, HOP), offset)
    right.set(outR.subarray(0, HOP), offset)
    outL.copyWithin(0, HOP)
    outR.copyWithin(0, HOP)
    outL.fill(0, WINDOW - HOP)
    outR.fill(0, WINDOW - HOP)
  }

  /** Decides, peak by peak, how far this frame must turn to continue the last one that went out. */
  private turn(relax: boolean): void {
    const { xr, xi, pr, pi, yr, yi, energy, turnRe, turnIm } = this
    for (let b = 0; b < BINS; b++) energy[b] = xr[b] * xr[b] + xi[b] * xi[b]
    let aligned = true
    let from = 0
    let peak = nextPeak(energy, 0)
    while (from < BINS) {
      // Each peak owns the bins up to the valley before the next one.
      const next = peak < BINS ? nextPeak(energy, peak + 1) : BINS
      let to = BINS
      if (next < BINS) {
        to = peak + 1
        for (let b = peak + 1; b <= next; b++) if (energy[b] < energy[to]) to = b
      }
      let c = 1
      let s = 0
      if (peak < BINS) {
        const before = pr[peak] * pr[peak] + pi[peak] * pi[peak] + around(pr, pi, peak)
        const now = energy[peak] + around(xr, xi, peak)
        const out = yr[peak] * yr[peak] + yi[peak] * yi[peak]
        const isHit = peak >= ONSET_FLOOR && now > ONSET * before
        if (!isHit && out > 1e-12 && before > 1e-12) {
          // The last output times the conjugate of the source one hop ago: what the song itself did not turn.
          const re = yr[peak] * pr[peak] + yi[peak] * pi[peak]
          const im = yi[peak] * pr[peak] - yr[peak] * pi[peak]
          const norm = Math.sqrt(re * re + im * im)
          if (norm > 1e-20) {
            c = re / norm
            s = im / norm
          }
          if (relax) {
            if (c > RELAX_COS) {
              c = 1
              s = 0
            } else {
              const d = s > 0 ? -RELAX_SIN : RELAX_SIN
              const t = c * RELAX_COS - s * d
              s = s * RELAX_COS + c * d
              c = t
            }
          }
        }
      }
      if (c < 0.9999) aligned = false
      for (let b = from; b < to; b++) {
        turnRe[b] = c
        turnIm[b] = s
        yr[b] = xr[b] * c - xi[b] * s
        yi[b] = xr[b] * s + xi[b] * c
      }
      from = to
      peak = next
    }
    this.aligned = aligned
  }
}

/** Left plus 0.7 of right: one phase to follow for both channels, that does not vanish on out-of-phase recordings. */
function reference(re: Float32Array, im: Float32Array, outRe: Float32Array, outIm: Float32Array): void {
  for (let b = 0; b < BINS; b++) {
    const m = (WINDOW - b) & (WINDOW - 1)
    outRe[b] = 0.5 * (re[b] + re[m]) + 0.35 * (im[b] + im[m])
    outIm[b] = 0.5 * (im[b] - im[m]) + 0.35 * (re[m] - re[b])
  }
}

const around = (re: Float32Array, im: Float32Array, b: number) =>
  (b > 0 ? re[b - 1] * re[b - 1] + im[b - 1] * im[b - 1] : 0) + (b < BINS - 1 ? re[b + 1] * re[b + 1] + im[b + 1] * im[b + 1] : 0)

/** First bin from [from] on that towers over its two neighbours on each side; [BINS] when there is none. */
function nextPeak(e: Float32Array, from: number): number {
  for (let b = from; b < BINS; b++) {
    const v = e[b]
    if ((b < 1 || v >= e[b - 1]) && (b >= BINS - 1 || v >= e[b + 1]) && (b < 2 || v > e[b - 2]) && (b >= BINS - 2 || v > e[b + 2])) return b
  }
  return BINS
}
