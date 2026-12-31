/**
 * Where the music is, for drawing. The sound card's clock moves in steps of whatever it plays at once (3 ms on some
 * machines, 50 on others); drawn as is, the wave shivers. This follows it on the screen's own clock and leans towards the
 * truth a little on every frame.
 */
export class Needle {
  private at = 0
  private seen = 0

  /** [heard]: what the sound card says, in frames. [time]: the frame's timestamp, ms. */
  follow(heard: number, time: number, running: boolean, rate: number): number {
    const elapsed = Math.min(100, Math.max(0, time - this.seen))
    this.seen = time
    if (!running) return (this.at = heard)
    const guess = this.at + (elapsed / 1000) * rate
    const error = heard - guess
    // A jump is a jump.
    if (Math.abs(error) > 0.12 * rate) return (this.at = heard)
    // Never backwards: a playhead that steps back is far more visible than one a few milliseconds late.
    return (this.at = Math.max(this.at, guess + error * 0.08))
  }
}
