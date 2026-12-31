/**
 * What the DJ thread and the speaker say to each other. The sound travels in chunks of finished stereo audio, a fraction of
 * a second ahead of being heard; the buffers go round and round between the two, so nothing is allocated while playing.
 */
export const CHUNK = 2048

export interface Chunk {
  /** Every jump starts a new take: chunks of an older one are thrown away. */
  take: number
  /** Set frame of the first sample. */
  frame: number
  left: Float32Array<ArrayBuffer>
  right: Float32Array<ArrayBuffer>
  /** The set ends with it: running out of sound after this one is not a gap. */
  last: boolean
}

export type ToSpeaker =
  | { type: 'chunk'; chunk: Chunk }
  /** Forget what is queued: the next chunks are of this take. */
  | { type: 'take'; take: number }

export type FromSpeaker =
  /** Empty buffers coming back; [queued] chunks of the current take are still waiting to be heard. */
  { type: 'used'; take: number; queued: number; buffers: ArrayBuffer[] }

/** The page talks to the speaker only to start and stop it, and hears where it is. */
export type SpeakerOrder = { type: 'connect'; port: MessagePort } | { type: 'run'; on: boolean }

export interface SpeakerNews {
  type: 'at'
  /**
   * Set frame that leaves the speaker at [time] (context seconds). With nothing left to play, the frame where the music
   * stopped; null after a jump, until its first sound arrives.
   */
  frame: number | null
  time: number
  running: boolean
  /** Times it has run dry since the start. */
  dry: number
}
