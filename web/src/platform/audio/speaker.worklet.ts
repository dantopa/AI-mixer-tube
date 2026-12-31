import { CHUNK, type Chunk, type FromSpeaker, type SpeakerNews, type SpeakerOrder, type ToSpeaker } from './protocol.ts'

declare const sampleRate: number
declare const currentTime: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: unknown): void

/** Samples to fade over when stopping, starting or jumping: long enough not to click, too short to notice. */
const FADE = Math.round(0.008 * sampleRate)
/** Tell the page where we are this often (blocks of 128), beside every time something changes. */
const REPORT_EVERY = 64

/** The audio thread's whole job: play chunks that are already mixed. All the thinking happens elsewhere, ahead of time. */
class Speaker extends AudioWorkletProcessor {
  private dj: MessagePort | null = null
  private queue: Chunk[] = []
  /** Which take is sounding, and after which of the page's jumps; and the one that is about to. */
  private now = { take: 0, jump: 0 }
  private pending: { take: number; jump: number } | null = null
  private offset = 0
  private used: ArrayBuffer[] = []
  private on = false
  /** Loudness of the output, 0..1: moves towards 1 while playing and 0 when it must stop or jump. */
  private level = 0
  private incoming: Chunk[] = []
  private dry = 0
  private wasDry = true
  /** Where the music stopped when the queue ran out. */
  private stoppedAt: number | null = null
  private sinceReport = 0

  constructor() {
    super()
    this.port.onmessage = ({ data }: MessageEvent<SpeakerOrder>) => {
      if (data.type === 'connect') {
        this.dj = data.port
        this.dj.onmessage = ({ data }: MessageEvent<ToSpeaker>) => this.receive(data)
      } else {
        this.on = data.on
        this.report(true)
      }
    }
  }

  private receive(m: ToSpeaker): void {
    const latest = this.pending ?? this.now
    if (m.type === 'take' && m.take === latest.take) {
      // A jump that came to nothing: the music goes on where it was.
      latest.jump = m.jump
      this.report(true)
    } else if (m.type === 'take') {
      // Let what is sounding fade out first, unless nothing is.
      this.pending = { take: m.take, jump: m.jump }
      this.incoming = []
      if (this.level === 0 || this.queue.length === 0) this.switchTake()
    } else if (m.chunk.take === latest.take) {
      if (this.pending) this.incoming.push(m.chunk)
      else this.queue.push(m.chunk)
    } else {
      this.recycle(m.chunk)
    }
  }

  private switchTake(): void {
    if (!this.pending) return
    for (const c of this.queue) this.recycle(c)
    this.queue = this.incoming
    this.incoming = []
    this.now = this.pending
    this.pending = null
    this.offset = 0
    this.level = 0
    this.stoppedAt = null
    // After a jump the sound of the new place may still be on its way: that is a wait, not a gap in the music.
    if (this.queue.length === 0) this.wasDry = true
    this.hand()
    this.report(true)
  }

  private recycle(c: Chunk): void {
    this.used.push(c.left.buffer, c.right.buffer)
  }

  /** Gives the used buffers back to the DJ, who takes it as "I have room for more". */
  private hand(): void {
    const buffers = this.used
    this.used = []
    this.dj?.postMessage({ type: 'used', take: this.now.take, queued: this.queue.length, buffers } satisfies FromSpeaker, buffers)
  }

  private report(now = false): void {
    if (!now && ++this.sinceReport < REPORT_EVERY) return
    this.sinceReport = 0
    const head = this.queue[0]
    const frame = head ? head.frame + this.offset : this.stoppedAt
    const until = head ? this.queue[this.queue.length - 1].frame + CHUNK : (frame ?? 0)
    this.port.postMessage({
      type: 'at',
      frame,
      until,
      jump: this.now.jump,
      time: currentTime,
      running: this.on && head !== undefined && !this.pending,
      dry: this.dry,
    } satisfies SpeakerNews)
  }

  process(_: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [left, right = left] = outputs[0]
    const jumping = this.pending !== null
    const target = this.on && !jumping ? 1 : 0
    if (this.queue.length === 0 || (target === 0 && this.level === 0)) {
      if (this.on && !this.wasDry && !jumping && this.queue.length === 0) {
        this.dry++
        this.wasDry = true
        this.report(true)
      }
      if (this.queue.length === 0) this.level = 0
      if (jumping) this.switchTake()
      this.report()
      return true
    }
    if (this.wasDry) {
      this.wasDry = false
      this.report(true)
    }
    for (let i = 0; i < left.length; i++) {
      const c = this.queue[0]
      if (!c) break
      if (this.level !== target) this.level = target > this.level ? Math.min(1, this.level + 1 / FADE) : Math.max(0, this.level - 1 / FADE)
      if (this.level === 0 && target === 0) break
      left[i] = c.left[this.offset] * this.level
      right[i] = c.right[this.offset] * this.level
      if (++this.offset === CHUNK) {
        this.offset = 0
        this.recycle(c)
        this.queue.shift()
        if (this.queue.length === 0) {
          this.stoppedAt = c.frame + CHUNK
          if (c.last) this.wasDry = true
        }
        this.hand()
      }
    }
    if (jumping && this.level === 0) this.switchTake()
    this.report()
    return true
  }
}

registerProcessor('speaker', Speaker)
