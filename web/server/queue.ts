export interface Clock {
  now(): number
  sleep(ms: number): Promise<void>
}

export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((done) => setTimeout(done, ms)) }

/** There is no room: come back in [seconds]. */
export class Full extends Error {
  readonly seconds: number

  constructor(seconds: number) {
    super(`too many requests waiting; try again in ${seconds} s`)
    this.name = 'Full'
    this.seconds = seconds
  }
}

/**
 * One request at a time, and never two closer than [gap]: the whole app shares one place in MusicBrainz's line, and when
 * somebody goes over the limit it turns down all of their requests, not only the ones too many.
 */
export class Queue {
  private readonly gap: number
  private readonly most: number
  private readonly clock: Clock
  private last: Promise<unknown> = Promise.resolve()
  private waiting = 0
  /** Nothing starts before this moment. */
  private next = 0

  constructor(gap: number, most: number, clock: Clock) {
    this.gap = gap
    this.most = most
    this.clock = clock
  }

  /** Does [job] when its turn comes. Throws `Full` at once when the line is too long to wait in. */
  run<T>(job: () => Promise<T>): Promise<T> {
    if (this.waiting >= this.most) throw new Full(this.wait())
    this.waiting++
    const turn = this.last.then(async () => {
      try {
        const early = this.next - this.clock.now()
        if (early > 0) await this.clock.sleep(early)
        this.next = this.clock.now() + this.gap
        return await job()
      } finally {
        this.waiting--
      }
    })
    this.last = turn.catch(() => {})
    return turn
  }

  /** Everybody stops for [ms]: they asked us to. */
  pause(ms: number): void {
    this.next = Math.max(this.next, this.clock.now() + ms)
  }

  /** Seconds somebody arriving now would wait, at least. */
  wait(): number {
    return Math.max(1, Math.ceil((Math.max(0, this.next - this.clock.now()) + this.waiting * this.gap) / 1000))
  }
}
