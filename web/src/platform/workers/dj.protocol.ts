import type { Analysis } from '../../core/analysis/analyze.ts'
import type { Direction, Taste, Wish } from '../../core/mix/director.ts'
import type { PlanFacts } from '../../core/mix/planner.ts'
import type { Transition } from '../../core/mix/transition.ts'

/** Orders from the page to the DJ. */
export type ToDj =
  | { type: 'speaker'; port: MessagePort }
  | { type: 'learn'; id: string; analysis: Analysis }
  /** What was known about a song no longer holds: its file is another one now. */
  | { type: 'forget'; id: string }
  | { type: 'order'; ids: string[] }
  | { type: 'taste'; taste: Taste }
  /** With [hear], that change is played from so many seconds before it, whatever was playing. */
  | { type: 'wish'; from: string; to: string; wish: Wish | null; hear?: { seconds: number; jump: number } }
  /** Asks for the DJ's other ideas for that change. */
  | { type: 'others'; from: string; to: string }
  | { type: 'mix-now' }
  /** The sound of a song it asked for ('needs'). */
  | { type: 'sound'; id: string; left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> }
  | { type: 'no-sound'; id: string }
  /** Songs the person is working on: their sound stays at hand wherever the music is. */
  | { type: 'hold'; ids: string[] }
  /** The page numbers its jumps, to tell the sound that comes after each one from the sound of before. */
  | { type: 'seek'; frame: number; jump: number }
  /** Seconds of finished sound to keep in front of the speaker. */
  | { type: 'ahead'; seconds: number }

/** News from the DJ to the page. */
export type FromDj =
  | { type: 'planned'; plan: PlannedSet }
  | { type: 'others'; from: string; to: string; transitions: Transition[] }
  /** The answer to 'mix-now': the change it chose, which is the person's from now on. */
  | { type: 'wished'; from: string; to: string; wish: Wish }
  /** It will want this song soon: decode it. */
  | { type: 'needs'; ids: string[] }
  | { type: 'waiting'; id: string | null }
  | { type: 'error'; message: string }

/** The set as the page needs it: no sound, no curves, only what happens when. */
export interface PlannedSet {
  songs: string[]
  spans: Direction['set']['spans']
  transitions: Transition[]
  facts: PlanFacts[]
  /** Set frames of every beat of every mix. */
  clocks: Float64Array[]
  length: number
  /** The music jumped here while planning it. */
  jumped?: number
}
