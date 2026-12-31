import { MEL_BANDS } from './mel.ts'

/** Per 20 ms frame: how much the network believes there is a beat, and a bar's first beat (log-odds). */
export interface BeatLogits {
  beat: Float32Array
  downbeat: Float32Array
}

/** Runs the network on one chunk of `frames * 128` log-mel values. */
export type BeatNet = (mel: Float32Array, frames: number) => Promise<BeatLogits>

/** Frames thrown away at each inner edge of a chunk, where the network had no context. */
const BORDER = 6

/**
 * Splits a song into overlapping chunks, in the paper's way: every frame takes the prediction of a chunk that saw at least
 * [BORDER] frames around it. The last chunk is moved back instead of padded, so it always sees real music.
 */
export async function trackBeats(
  net: BeatNet,
  mel: { frames: number; data: Float32Array },
  chunk: number,
  onProgress?: (share: number) => void,
): Promise<BeatLogits> {
  const { frames, data } = mel
  const beat = new Float32Array(frames)
  const downbeat = new Float32Array(frames)
  const size = Math.min(chunk, frames)
  const step = Math.max(1, size - 2 * BORDER)
  const starts: number[] = []
  for (let s = 0; ; s += step) {
    if (s + size >= frames) {
      starts.push(frames - size)
      break
    }
    starts.push(s)
  }
  // Last to first: on the overlaps the earlier chunk wins, as in the reference implementation.
  for (let i = starts.length - 1; i >= 0; i--) {
    const s = starts[i]
    const out = await net(data.slice(s * MEL_BANDS, (s + size) * MEL_BANDS), size)
    const from = i === 0 ? 0 : BORDER
    const to = i === starts.length - 1 ? size : size - BORDER
    beat.set(out.beat.subarray(from, to), s + from)
    downbeat.set(out.downbeat.subarray(from, to), s + from)
    onProgress?.((starts.length - i) / starts.length)
  }
  return { beat, downbeat }
}
