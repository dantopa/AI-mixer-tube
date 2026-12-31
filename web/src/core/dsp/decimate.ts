/** Half-band Kaiser low-pass for the 2:1 decimation (stop band > 90 dB, transition centred on a quarter of the rate). */
const HALF_TAPS = 31

function halfBand(): Float64Array {
  const beta = 9
  const i0 = (x: number) => {
    let sum = 1
    let term = 1
    for (let k = 1; k < 30; k++) {
      term *= (x / (2 * k)) ** 2
      sum += term
    }
    return sum
  }
  // Odd offsets only: the even ones are zero in a half-band filter, the centre is 1/2.
  const taps = new Float64Array(HALF_TAPS)
  const span = 2 * HALF_TAPS
  let sum = 0
  for (let k = 0; k < HALF_TAPS; k++) {
    const m = 2 * k + 1
    const window = i0(beta * Math.sqrt(1 - (m / span) ** 2)) / i0(beta)
    taps[k] = (Math.sin((Math.PI * m) / 2) / (Math.PI * m)) * window
    sum += taps[k]
  }
  for (let k = 0; k < HALF_TAPS; k++) taps[k] *= 0.25 / sum
  return taps
}

const TAPS = halfBand()

/** Mono sum of a stereo pair at half the rate, zero delay: 44.1 kHz stereo in, the 22.05 kHz mono the analysis runs on out. */
export function halfRateMono(left: Float32Array, right: Float32Array): Float32Array {
  const n = left.length
  const edge = 2 * HALF_TAPS
  // Silence on both sides, so that the loop below needs no bounds.
  const x = new Float32Array(n + 2 * edge + 1)
  for (let i = 0; i < n; i++) x[edge + i] = 0.5 * (left[i] + right[i])
  const out = new Float32Array(Math.ceil(n / 2))
  for (let o = 0; o < out.length; o++) {
    const c = edge + 2 * o
    let y = 0.5 * x[c]
    for (let k = 0, m = 1; k < HALF_TAPS; k++, m += 2) y += TAPS[k] * (x[c - m] + x[c + m])
    out[o] = y
  }
  return out
}
