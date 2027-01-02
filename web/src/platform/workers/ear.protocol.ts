import type { Analysis, AnalysisStep, Glimpse } from '../../core/analysis/analyze.ts'

export type ToEar =
  | { type: 'listen'; job: number; left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> }
  /** Nobody wants to know any more. */
  | { type: 'cancel'; job: number }

export type FromEar =
  /** First, and quickly: enough to start playing it. */
  | { type: 'sketch'; job: number; analysis: Analysis }
  /** What it looks like, for drawing it while the rest is worked out. */
  | { type: 'wave'; job: number; wave: Uint8Array<ArrayBuffer> }
  | { type: 'glimpse'; job: number; glimpse: Glimpse }
  | { type: 'progress'; job: number; step: AnalysisStep; share: number }
  | { type: 'heard'; job: number; analysis: Analysis }
  | { type: 'failed'; job: number; reason: 'no-beat' | 'error'; message: string }
