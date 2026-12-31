/**
 * In-place complex FFT of a fixed power-of-two size.
 *
 * Radix-4 butterflies over a digit-reversed input (with one radix-2 pass when log2(n) is odd). Storage is Float32, the
 * arithmetic is double. Nothing is allocated after construction, so it is safe in a render loop.
 */
export class FFT {
  readonly size: number
  private readonly cos: Float64Array
  private readonly sin: Float64Array
  private readonly swaps: Uint32Array

  constructor(size: number) {
    if (size < 4 || (size & (size - 1)) !== 0) throw new Error(`FFT size must be a power of two >= 4, got ${size}`)
    this.size = size
    this.cos = new Float64Array(size)
    this.sin = new Float64Array(size)
    for (let i = 0; i < size; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size)
      this.sin[i] = -Math.sin((2 * Math.PI * i) / size)
    }
    const bits = Math.log2(size)
    const swaps: number[] = []
    for (let i = 0; i < size; i++) {
      let r = 0
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b)
      if (r > i) swaps.push(i, r)
    }
    this.swaps = Uint32Array.from(swaps)
  }

  forward(re: Float32Array, im: Float32Array): void {
    this.transform(re, im)
  }

  /** Inverse, scaled by 1/n: `inverse(forward(x)) = x`. */
  inverse(re: Float32Array, im: Float32Array): void {
    // The forward transform with the real and imaginary parts exchanged is the inverse, unscaled.
    this.transform(im, re)
    const k = 1 / this.size
    for (let i = 0; i < this.size; i++) {
      re[i] *= k
      im[i] *= k
    }
  }

  private transform(re: Float32Array, im: Float32Array): void {
    const { size: n, cos, sin, swaps } = this
    for (let s = 0; s < swaps.length; s += 2) {
      const i = swaps[s]
      const j = swaps[s + 1]
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
    // After a bit reversal, pairs of radix-2 stages are merged into one radix-4 stage.
    let half: number
    if (Math.log2(n) % 2 === 1) {
      for (let i = 0; i < n; i += 2) {
        const ar = re[i],
          ai = im[i],
          br = re[i + 1],
          bi = im[i + 1]
        re[i] = ar + br
        im[i] = ai + bi
        re[i + 1] = ar - br
        im[i + 1] = ai - bi
      }
      half = 2
    } else {
      half = 1
    }
    for (; half < n; half *= 4) {
      const span = half * 4
      const step = n / span
      for (let k = 0; k < half; k++) {
        const w1 = k * step
        const w2 = 2 * w1
        const w3 = 3 * w1
        const c1 = cos[w1],
          s1 = sin[w1],
          c2 = cos[w2],
          s2 = sin[w2],
          c3 = cos[w3],
          s3 = sin[w3]
        for (let i0 = k; i0 < n; i0 += span) {
          const i1 = i0 + half
          const i2 = i1 + half
          const i3 = i2 + half
          // Bit-reversed order: the second quarter carries W^2k, the third W^k.
          const br = re[i1] * c2 - im[i1] * s2
          const bi = re[i1] * s2 + im[i1] * c2
          const cr = re[i2] * c1 - im[i2] * s1
          const ci = re[i2] * s1 + im[i2] * c1
          const dr = re[i3] * c3 - im[i3] * s3
          const di = re[i3] * s3 + im[i3] * c3
          const ar = re[i0],
            ai = im[i0]
          const p0r = ar + br,
            p0i = ai + bi
          const p1r = ar - br,
            p1i = ai - bi
          const p2r = cr + dr,
            p2i = ci + di
          const p3r = cr - dr,
            p3i = ci - di
          re[i0] = p0r + p2r
          im[i0] = p0i + p2i
          re[i1] = p1r + p3i
          im[i1] = p1i - p3r
          re[i2] = p0r - p2r
          im[i2] = p0i - p2i
          re[i3] = p1r - p3i
          im[i3] = p1i + p3r
        }
      }
    }
  }
}

/** Periodic Hann window (the one whose 75 % overlaps sum to a constant). */
export function hann(n: number): Float32Array {
  const w = new Float32Array(n)
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)
  return w
}
