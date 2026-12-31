import { SAMPLE_RATE } from '../../core/audio.ts'
import type { SpeakerNews, SpeakerOrder } from './protocol.ts'
import speakerUrl from './speaker.worklet.ts?worker&url'

/** The sound card's side of the page: one context, one speaker, one volume. */
export class Output {
  private readonly context: AudioContext
  private readonly node: AudioWorkletNode
  private readonly volume: GainNode
  private news: SpeakerNews = { type: 'at', frame: null, until: 0, jump: 0, time: 0, running: false, dry: 0 }

  private constructor(context: AudioContext, node: AudioWorkletNode) {
    this.context = context
    this.node = node
    this.volume = context.createGain()
    node.connect(this.volume).connect(context.destination)
    node.port.onmessage = ({ data }: MessageEvent<SpeakerNews>) => {
      this.news = data
    }
  }

  /** [dj] is the DJ's end of the line. Call it from a tap: browsers only let sound out after one. */
  static async open(dj: MessagePort): Promise<Output> {
    // iPhones silence Web Audio when the screen locks, unless the page says it is a player.
    const session = (navigator as { audioSession?: { type: string } }).audioSession
    if (session) session.type = 'playback'
    const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'playback' })
    // Now and not later: once anything has been waited for, an iPhone no longer counts it as the person's tap.
    void context.resume()
    await context.audioWorklet.addModule(speakerUrl)
    const node = new AudioWorkletNode(context, 'speaker', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
    node.port.postMessage({ type: 'connect', port: dj } satisfies SpeakerOrder, [dj])
    return new Output(context, node)
  }

  async run(on: boolean): Promise<void> {
    if (on && this.context.state !== 'running') await this.context.resume()
    this.node.port.postMessage({ type: 'run', on } satisfies SpeakerOrder)
  }

  setVolume(v: number): void {
    this.volume.gain.setTargetAtTime(v * v, this.context.currentTime, 0.02)
  }

  /**
   * Set frame coming out of the loudspeaker right now, the device's own delay included. Null while the music asked for with
   * jump number [jump] has not come out yet: until then, what sounds belongs somewhere else.
   */
  heard(jump: number): number | null {
    const { frame, time, running } = this.news
    if (frame === null || this.news.jump !== jump) return null
    if (!running) return frame
    const delay = this.context.outputLatency || this.context.baseLatency || 0
    return Math.max(0, frame + (this.context.currentTime - time - delay) * SAMPLE_RATE)
  }

  /** Set frame up to which the sound is made and on its way out; null like [heard]. */
  mixed(jump: number): number | null {
    return this.news.frame === null || this.news.jump !== jump ? null : this.news.until
  }

  /** Times the sound has run dry. */
  get dry(): number {
    return this.news.dry
  }

  get state(): AudioContextState | 'interrupted' {
    return this.context.state as AudioContextState | 'interrupted'
  }

  onStateChange(f: () => void): void {
    this.context.onstatechange = f
  }
}
