import { SAMPLE_RATE } from '../audio.ts'
import { highpass, lowpass } from '../dsp/biquad.ts'
import type { EchoSettings } from './timeline.ts'

/**
 * A tempo-synced echo that thins out as it repeats, bouncing between the two sides: what is left ringing when a song is cut.
 */
export class Echo {
  /** Its end and its level can change while it rings; the delay cannot. */
  settings: EchoSettings
  private readonly bufL: Float32Array
  private readonly bufR: Float32Array
  private pos = 0
  private readonly hp = highpass(250, SAMPLE_RATE)
  private readonly lp = lowpass(4500, SAMPLE_RATE)
  private readonly state = new Float64Array(8)

  constructor(settings: EchoSettings) {
    this.settings = settings
    const n = Math.max(64, Math.round(settings.delay))
    this.bufL = new Float32Array(n)
    this.bufR = new Float32Array(n)
  }

  /** Feeds [inL]/[inR] in and adds the repeats to [outL]/[outR]. */
  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, at: number): void {
    const { bufL, bufR, hp, lp, state: z } = this
    const { feedback, until } = this.settings
    const n = bufL.length
    const fade = SAMPLE_RATE / 4
    for (let i = 0; i < inL.length; i++) {
      const l = bufL[this.pos]
      const r = bufR[this.pos]
      const g = Math.min(1, Math.max(0, (until - at - i) / fade))
      outL[i] += l * g
      outR[i] += r * g
      // Crossed over, thinned at both ends, and back in.
      const a = inL[i] + feedback * r
      const b = inR[i] + feedback * l
      const a1 = hp.b0 * a + z[0]
      z[0] = hp.b1 * a - hp.a1 * a1 + z[1]
      z[1] = hp.b2 * a - hp.a2 * a1
      const a2 = lp.b0 * a1 + z[2]
      z[2] = lp.b1 * a1 - lp.a1 * a2 + z[3]
      z[3] = lp.b2 * a1 - lp.a2 * a2
      const b1 = hp.b0 * b + z[4]
      z[4] = hp.b1 * b - hp.a1 * b1 + z[5]
      z[5] = hp.b2 * b - hp.a2 * b1
      const b2 = lp.b0 * b1 + z[6]
      z[6] = lp.b1 * b1 - lp.a1 * b2 + z[7]
      z[7] = lp.b2 * b1 - lp.a2 * b2
      bufL[this.pos] = a2
      bufR[this.pos] = b2
      this.pos = this.pos + 1 === n ? 0 : this.pos + 1
    }
  }
}
