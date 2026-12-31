import type { SetSong } from '../../core/mix/set.ts'
import type { Transition } from '../../core/mix/transition.ts'

export type TapeFormat = 'mp3' | 'wav'

export type ToTape =
  | { type: 'start'; songs: SetSong[]; transitions: Transition[]; format: TapeFormat; title: string; notes: string }
  | { type: 'sound'; id: string; left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> }
  | { type: 'no-sound'; id: string }

export type FromTape =
  { type: 'needs'; id: string } | { type: 'progress'; share: number } | { type: 'done'; file: Blob } | { type: 'failed'; message: string }
