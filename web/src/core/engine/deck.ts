import { SAMPLE_RATE } from '../audio.ts'
import { OPEN, SourceMap, type Clip } from './timeline.ts'
import { HOP, Vocoder, WINDOW, type ReadSource } from './vocoder.ts'

const BINS = WINDOW / 2 + 1

/** Isolator crossovers (Hz): each band hands over to the next along this span, the three always adding up to one. */
const LOW_MID: [number, number] = [140, 280]
const MID_HIGH: [number, number] = [2000, 4200]

const hz = (bin: number) => (bin * SAMPLE_RATE) / WINDOW
const ramp = (f: number, [a, b]: [number, number]) => {
  const x = Math.min(1, Math.max(0, Math.log(Math.max(f, 1) / a) / Math.log(b / a)))
  return x * x * (3 - 2 * x)
}
const LOW = Float32Array.from({ length: BINS }, (_, b) => 1 - ramp(hz(b), LOW_MID))
const HIGH = Float32Array.from({ length: BINS }, (_, b) => ramp(hz(b), MID_HIGH))

/** Speeds closer to 1 than this let the vocoder walk back to the recorded phases. */
const NEARLY_ONE = 0.003

/**
 * Plays one clip of the timeline, hop by hop. While the song plays alone, untouched, it is copied sample by sample; the
 * vocoder comes in only where a mix bends the tempo or turns a knob, and leaves once it is back to doing nothing.
 */
export class Deck {
  clip: Clip
  private map: SourceMap
  private readonly read: ReadSource
  private readonly vocoder = new Vocoder()
  private readonly gains = new Float32Array(BINS)
  private spectral = false
  /** Consecutive frames the vocoder has been at the original phases. */
  private aligned = 0
  private next = -1
  private readonly l = new Float32Array(HOP)
  private readonly r = new Float32Array(HOP)

  constructor(clip: Clip, read: ReadSource) {
    this.clip = clip
    this.map = new SourceMap(clip.segments)
    this.read = read
  }

  /** The same song with a different future (its exit was re-planned): what is sounding now does not change. */
  replace(clip: Clip): void {
    this.clip = clip
    this.map = new SourceMap(clip.segments)
  }

  /** Before the fader: hop [k] of the set (frames k * HOP and on) of this clip, valid until the next call. */
  render(k: number): { left: Float32Array; right: Float32Array } {
    if (k !== this.next) this.spectral = false
    this.next = k + 1
    const plain = this.isPlain(k)
    if (!this.spectral && plain !== null) {
      this.read(plain, HOP, this.l, this.r)
    } else {
      if (!this.spectral) {
        // Warm up on what has already sounded, so that the first hop out continues the copy exactly.
        this.vocoder.reset()
        this.aligned = 0
        for (let j = k - 1; j <= k + 1; j++) this.frame(j)
        this.spectral = true
      }
      this.frame(k + 2)
      if (plain !== null && this.aligned >= 4) this.spectral = false
    }
    this.trim(k)
    return { left: this.l, right: this.r }
  }

  /** Source frame where hop [k] starts if it can be copied as is; null when it needs the vocoder. */
  private isPlain(k: number): number | null {
    const from = (k - 2) * HOP
    const to = (k + 3) * HOP
    const seg = this.map.segment(Math.max(from, this.clip.start))
    if (seg.span !== seg.length || to > seg.at + seg.length) return null
    const { low, mid, high, highpass, lowpass } = this.clip.knobs
    if (!low.isFlat(1, from, to) || !mid.isFlat(1, from, to) || !high.isFlat(1, from, to)) return null
    if (!highpass.isFlat(OPEN.highpass, from, to) || !lowpass.isFlat(OPEN.lowpass, from, to)) return null
    return Math.round(seg.from + k * HOP - seg.at)
  }

  private frame(k: number): void {
    const at = k * HOP
    const seg = this.map.segment(at)
    const relax = Math.abs(seg.span / seg.length - 1) < NEARLY_ONE
    this.vocoder.frame(this.read, Math.round(this.map.source(at)), this.fillGains(at), relax)
    this.aligned = this.vocoder.isAligned ? this.aligned + 1 : 0
    this.vocoder.take(this.l, this.r, 0)
  }

  private fillGains(at: number): Float32Array | null {
    const { knobs } = this.clip
    const low = knobs.low.value(at)
    const mid = knobs.mid.value(at)
    const high = knobs.high.value(at)
    const hp = knobs.highpass.value(at)
    const lp = knobs.lowpass.value(at)
    const flat = low === 1 && mid === 1 && high === 1
    if (flat && hp <= OPEN.highpass && lp >= OPEN.lowpass) return null
    const g = this.gains
    for (let b = 0; b < BINS; b++) g[b] = low * LOW[b] + mid * (1 - LOW[b] - HIGH[b]) + high * HIGH[b]
    // Fourth-order slopes with a bump at the corner: the sound of the filter knob.
    if (hp > OPEN.highpass) for (let b = 0; b < BINS; b++) g[b] *= sweep(hp / Math.max(hz(b), 1), bump(hp / OPEN.highpass))
    if (lp < OPEN.lowpass) for (let b = 0; b < BINS; b++) g[b] *= sweep(hz(b) / lp, bump(OPEN.lowpass / lp))
    return g
  }

  /** Silence outside the clip, with a few samples of fade so that a cut never clicks. */
  private trim(k: number): void {
    const { start, end } = this.clip
    const at = k * HOP
    if (at >= start && at + HOP <= end) return
    const fade = 128
    for (let i = 0; i < HOP; i++) {
      const f = at + i
      const g = Math.min(1, Math.max(0, Math.min((f - start) / fade, (end - f) / fade)))
      this.l[i] *= g
      this.r[i] *= g
    }
  }
}

/** [x] = how far into the stop band (1 = the corner). */
function sweep(x: number, resonance: number): number {
  const x2 = x * x
  const x4 = x2 * x2
  const slope = 1 / Math.sqrt(1 + x4 * x4)
  if (resonance === 0) return slope
  const octaves = Math.log2(Math.max(x, 1e-3))
  return slope * (1 + resonance * Math.exp(-((octaves / 0.35) ** 2)))
}

/** The resonance comes in with the sweep: an almost open filter must not colour the sound. */
const bump = (ratio: number) => 0.6 * Math.min(1, Math.max(0, Math.log2(ratio) / 3))
