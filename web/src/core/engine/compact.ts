import type { ReadSource } from './vocoder.ts'

/**
 * A song held in 16 bits per sample: four minutes take 40 MB instead of 80, and phones have little to spare. Scaled to its
 * own peak, so nothing is clipped.
 *
 * It can be read from the start, out of the floats it came in: packing takes a while, and whoever is mixing cannot wait for
 * it. Call [pack] until it says it is done, with whatever is urgent in between.
 */
export class PackedSong {
  private floats: [Float32Array, Float32Array] | null
  private readonly packed: [Int16Array, Int16Array]
  private readonly length: number
  private peak = 1e-6
  private measured = 0
  private done = 0

  constructor(left: Float32Array, right: Float32Array) {
    this.floats = [left, right]
    this.length = left.length
    this.packed = [new Int16Array(left.length), new Int16Array(left.length)]
  }

  /** Goes on for [frames] more; true once the floats have been let go. */
  pack(frames: number): boolean {
    const { floats, packed, length } = this
    if (!floats) return true
    if (this.measured < length) {
      const to = Math.min(length, this.measured + frames)
      let { peak } = this
      for (const x of floats) {
        for (let i = this.measured; i < to; i++) {
          const v = x[i]
          if (v > peak) peak = v
          else if (-v > peak) peak = -v
        }
      }
      this.peak = peak
      this.measured = to
      return false
    }
    const to = Math.min(length, this.done + frames)
    const scale = 32767 / this.peak
    for (let c = 0; c < 2; c++) {
      const [x, out] = [floats[c], packed[c]]
      for (let i = this.done; i < to; i++) out[i] = Math.round(x[i] * scale)
    }
    this.done = to
    if (to === length) this.floats = null
    return this.floats === null
  }

  readonly read: ReadSource = (start, count, l, r) => {
    const [a, b] = this.floats ?? this.packed
    const scale = this.floats ? 1 : this.peak / 32767
    for (let i = 0, j = start; i < count; i++, j++) {
      const inside = j >= 0 && j < this.length
      l[i] = inside ? a[j] * scale : 0
      r[i] = inside ? b[j] * scale : 0
    }
  }
}

/** Packed in one go, for whoever has nobody waiting. */
export function compact(left: Float32Array, right: Float32Array): ReadSource {
  const song = new PackedSong(left, right)
  while (!song.pack(left.length));
  return song.read
}
