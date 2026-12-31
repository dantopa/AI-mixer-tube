import { SAMPLE_RATE } from '../audio.ts'

const LOOKAHEAD = 256
const CEILING = 0.97
const RELEASE = Math.exp(-1 / (0.12 * SAMPLE_RATE))

/**
 * Catches the peaks two songs make together. It sees them [LOOKAHEAD] frames before they come out and eases down in time,
 * so nothing clips and nothing pumps; music under the ceiling passes untouched, [LOOKAHEAD] frames later.
 */
export class Limiter {
  static readonly latency = LOOKAHEAD
  private readonly l = new Float32Array(LOOKAHEAD)
  private readonly r = new Float32Array(LOOKAHEAD)
  /** Gain each frame in the delay line needs, and the running minimum over it. */
  private readonly need = new Float32Array(LOOKAHEAD).fill(1)
  private pos = 0
  private held = 1
  private gain = 1
  /** Lowest gain applied since last asked: how hard it is working. */
  private deepest = 1

  reset(): void {
    this.l.fill(0)
    this.r.fill(0)
    this.need.fill(1)
    this.held = 1
    this.gain = 1
  }

  process(left: Float32Array, right: Float32Array): void {
    const { l, r, need } = this
    const attack = 1 - Math.exp(-4 / LOOKAHEAD)
    for (let i = 0; i < left.length; i++) {
      const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]))
      // As it will be read back from the delay line: a rounding apart, a peak would never be seen leaving it.
      const wanted = peak > CEILING ? Math.fround(CEILING / peak) : 1
      const leaving = need[this.pos]
      const outL = l[this.pos]
      const outR = r[this.pos]
      l[this.pos] = left[i]
      r[this.pos] = right[i]
      need[this.pos] = wanted
      this.pos = (this.pos + 1) % LOOKAHEAD
      if (wanted < this.held) this.held = wanted
      else if (leaving <= this.held) {
        let low = 1
        for (let k = 0; k < LOOKAHEAD; k++) if (need[k] < low) low = need[k]
        this.held = low
      }
      if (this.held < this.gain) this.gain += (this.held - this.gain) * attack
      else this.gain = this.held + (this.gain - this.held) * RELEASE
      // The last word: whatever the smoothing has not reached yet is held at the ceiling.
      const g = Math.min(this.gain, leaving)
      if (g < this.deepest) this.deepest = g
      left[i] = outL * g
      right[i] = outR * g
    }
  }

  /** Gain reduction (dB, 0 or less) since the last call. */
  takeReduction(): number {
    const d = 20 * Math.log10(this.deepest)
    this.deepest = 1
    return d
  }
}
