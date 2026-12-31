/** Second-order filter coefficients, normalised (a0 = 1). */
export interface Biquad {
  b0: number
  b1: number
  b2: number
  a1: number
  a2: number
}

const from = (b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): Biquad => ({
  b0: b0 / a0,
  b1: b1 / a0,
  b2: b2 / a0,
  a1: a1 / a0,
  a2: a2 / a0,
})

export const BUTTERWORTH = Math.SQRT1_2

export function lowpass(hz: number, rate: number, q = BUTTERWORTH): Biquad {
  const w = (2 * Math.PI * hz) / rate
  const alpha = Math.sin(w) / (2 * q)
  const c = Math.cos(w)
  return from((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha)
}

export function highpass(hz: number, rate: number, q = BUTTERWORTH): Biquad {
  const w = (2 * Math.PI * hz) / rate
  const alpha = Math.sin(w) / (2 * q)
  const c = Math.cos(w)
  return from((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha)
}

/** The two stages of the K-weighting of ITU-R BS.1770, for any sample rate. */
export function kWeighting(rate: number): [Biquad, Biquad] {
  const shelf = (() => {
    const k = Math.tan((Math.PI * 1681.974450955533) / rate)
    const vh = 10 ** (3.999843853973347 / 20)
    const vb = vh ** 0.4996667741545416
    const q = 0.7071752369554196
    return from(
      vh + (vb * k) / q + k * k,
      2 * (k * k - vh),
      vh - (vb * k) / q + k * k,
      1 + k / q + k * k,
      2 * (k * k - 1),
      1 - k / q + k * k,
    )
  })()
  const k = Math.tan((Math.PI * 38.13547087602444) / rate)
  const q = 0.5003270373238773
  const a0 = 1 + k / q + k * k
  return [shelf, { b0: 1, b1: -2, b2: 1, a1: (2 * (k * k - 1)) / a0, a2: (1 - k / q + k * k) / a0 }]
}

/** Filters [x] into [out] (may be the same array), starting from rest. */
export function filter(x: Float32Array, f: Biquad, out: Float32Array = new Float32Array(x.length)): Float32Array {
  const { b0, b1, b2, a1, a2 } = f
  let z1 = 0
  let z2 = 0
  for (let i = 0; i < x.length; i++) {
    const v = x[i]
    const y = b0 * v + z1
    z1 = b1 * v - a1 * y + z2
    z2 = b2 * v - a2 * y
    out[i] = y
  }
  return out
}
