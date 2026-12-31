import type { ReadSource } from './vocoder.ts'

/**
 * A song held in 16 bits per sample: four minutes take 40 MB instead of 80, and phones have little to spare. Scaled to its
 * own peak, so nothing is clipped.
 */
export function compact(left: Float32Array, right: Float32Array): ReadSource {
  let peak = 1e-6
  for (const x of [left, right]) for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]))
  const pack = (x: Float32Array) => {
    const out = new Int16Array(x.length)
    for (let i = 0; i < x.length; i++) out[i] = Math.round((x[i] * 32767) / peak)
    return out
  }
  const a = pack(left)
  const b = pack(right)
  const scale = peak / 32767
  return (start, count, l, r) => {
    for (let i = 0, j = start; i < count; i++, j++) {
      const inside = j >= 0 && j < a.length
      l[i] = inside ? a[j] * scale : 0
      r[i] = inside ? b[j] * scale : 0
    }
  }
}
