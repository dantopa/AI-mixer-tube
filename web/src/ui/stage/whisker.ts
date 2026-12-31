/**
 * One of the fish's whiskers: a string held at the lip and free at the tip, that the music plucks. Every hit pushes it near
 * the lip and the push travels out along it, the way a real one would.
 */
export class Whisker {
  private readonly at: Float32Array
  private readonly speed: Float32Array
  private last = 0

  constructor(points = 18) {
    this.at = new Float32Array(points)
    this.speed = new Float32Array(points)
  }

  /** [level] 0..1 of what it is feeling, [dt] seconds since the last time. */
  feel(level: number, dt: number): void {
    const { at, speed } = this
    const n = at.length
    const push = Math.max(0, level - this.last) * 260
    this.last = level
    const steps = 6
    const h = Math.min(0.034, dt) / steps
    for (let s = 0; s < steps; s++) {
      for (let i = 1; i < n; i++) {
        const next = i + 1 < n ? at[i + 1] : at[i]
        const pull = 5200 * (at[i - 1] - 2 * at[i] + next) - 90 * at[i] - 5.5 * speed[i]
        speed[i] += (pull + (i <= 3 ? push * 30 : 0)) * h
      }
      for (let i = 1; i < n; i++) at[i] += speed[i] * h
    }
  }

  /** Sideways displacement (px) at [s] along it, 0 = lip, 1 = tip. */
  bend(s: number): number {
    const p = s * (this.at.length - 1)
    const i = Math.min(this.at.length - 2, Math.floor(p))
    return this.at[i] + (this.at[i + 1] - this.at[i]) * (p - i)
  }

  rest(): void {
    this.at.fill(0)
    this.speed.fill(0)
    this.last = 0
  }
}
