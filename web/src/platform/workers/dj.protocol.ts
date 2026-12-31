import type { Analysis } from '../../core/analysis/analyze.ts'
import type { Direction, Taste, Wish } from '../../core/mix/director.ts'
import type { PlanFacts } from '../../core/mix/planner.ts'
import type { Transition } from '../../core/mix/transition.ts'

/** Orders from the page to the DJ. */
export type ToDj =
  | { type: 'speaker'; port: MessagePort }
  | { type: 'learn'; id: string; analysis: Analysis }
  | { type: 'order'; ids: string[] }
  | { type: 'taste'; taste: Taste }
  | { type: 'wish'; from: string; to: string; wish: Wish | null }
  | { type: 'mix-now' }
  /** The sound of a song it asked for ('needs'). */
  | { type: 'sound'; id: string; left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> }
  | { type: 'no-sound'; id: string }
  | { type: 'seek'; frame: number }
  /** Seconds of finished sound to keep in front of the speaker. */
  | { type: 'ahead'; seconds: number }

/** News from the DJ to the page. */
export type FromDj =
  | { type: 'planned'; plan: PlannedSet }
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
}
