/** How a value moves from the previous point to this one. */
export type Shape = 'line' | 'smooth' | 'power-in' | 'power-out' | 'hold' | 'octaves'

export interface Point {
  /** Set frame. */
  at: number
  value: number
  shape?: Shape
}

/**
 * One automated knob over the set's timeline: flat before the first point and after the last. Reading it forward is O(1)
 * (it remembers where it was), which is how the renderer reads it.
 */
export class Curve {
  readonly points: readonly Point[]
  private i = 0

  constructor(points: readonly Point[]) {
    if (points.length === 0) throw new Error('A curve needs at least one point')
    this.points = points
  }

  static flat(value: number): Curve {
    return new Curve([{ at: 0, value }])
  }

  value(at: number): number {
    const p = this.points
    if (at < p[this.i].at) this.i = 0
    while (this.i + 1 < p.length && p[this.i + 1].at <= at) this.i++
    const a = p[this.i]
    const b = p[this.i + 1]
    if (!b || at <= a.at) return a.value
    const x = (at - a.at) / (b.at - a.at)
    switch (b.shape) {
      case 'hold':
        return a.value
      case 'smooth':
        return a.value + (b.value - a.value) * x * x * (3 - 2 * x)
      // The two halves of an equal-power cross-fade.
      case 'power-in':
        return a.value + (b.value - a.value) * Math.sin((x * Math.PI) / 2)
      case 'power-out':
        return b.value + (a.value - b.value) * Math.cos((x * Math.PI) / 2)
      // For frequencies: equal steps sound equal.
      case 'octaves':
        return a.value * (b.value / a.value) ** x
      default:
        return a.value + (b.value - a.value) * x
    }
  }

  /** True when the value is [value] all the way from [from] to [to]. */
  isFlat(value: number, from: number, to: number): boolean {
    if (this.value(from) !== value || this.value(to) !== value) return false
    for (const p of this.points) if (p.at > from && p.at < to && p.value !== value) return false
    return true
  }
}
