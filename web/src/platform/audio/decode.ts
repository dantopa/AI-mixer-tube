import { SAMPLE_RATE } from '../../core/audio.ts'
import { giveBack } from '../memory.ts'

export class UnplayableError extends Error {
  constructor(cause: unknown) {
    super('This browser cannot decode the recording', { cause })
    this.name = 'UnplayableError'
  }
}

let context: OfflineAudioContext | null = null

/** Any recording the browser understands, as stereo samples at the app's rate. The browser decodes off the page's thread. */
export async function decode(bytes: ArrayBuffer): Promise<{ left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> }> {
  context ??= new OfflineAudioContext(2, 1, SAMPLE_RATE)
  let audio: AudioBuffer
  try {
    audio = await context.decodeAudioData(bytes)
  } catch (e) {
    throw new UnplayableError(e)
  }
  // Copies: the buffer's own memory cannot be handed to another thread.
  const channel = (i: number) => {
    const x = new Float32Array(audio.length)
    audio.copyFromChannel(x, i)
    return x
  }
  const left = channel(0)
  const right = audio.numberOfChannels > 1 ? channel(1) : left.slice()
  try {
    for (let i = 0; i < audio.numberOfChannels; i++) giveBack(audio.getChannelData(i))
  } catch {
    // This browser does not let go of them before it wants to.
  }
  return { left, right }
}
