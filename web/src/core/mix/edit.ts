import type { Analysis } from '../analysis/analyze.ts'
import { beatTime } from './set.ts'
import type { Style, Transition } from './transition.ts'

/**
 * Changes made by hand to a change of song. The moment that matters is the bar where the songs change hands: length and
 * style are changed around it, and moving a song moves only that song.
 */

const PER_BAR = 4

/** Bars the two play together before and after changing hands. */
export function shapeOf(t: Transition): { before: number; after: number } {
  return { before: t.swap / PER_BAR, after: (t.beats - t.swap) / PER_BAR }
}

/** The outgoing song leaves [bars] later (or earlier, when negative) in its own music. */
export const moveOut = (t: Transition, bars: number): Transition => ({ ...t, outBeat: t.outBeat + bars * PER_BAR * t.outStep, nudge: 0 })

/** The incoming song comes in from [bars] later in its own music. */
export const moveIn = (t: Transition, bars: number): Transition => ({ ...t, inBeat: t.inBeat + bars * PER_BAR * t.inStep, nudge: 0 })

/** Other lengths, with the hands changing at the same place of both songs. */
export function reshape(t: Transition, before: number, after: number): Transition {
  const by = t.swap - before * PER_BAR
  return { ...t, outBeat: t.outBeat + by * t.outStep, inBeat: t.inBeat + by * t.inStep, beats: (before + after) * PER_BAR, swap: before * PER_BAR }
}

/** What each trick needs around the change of hands, when it comes from another one. */
const USUAL: Record<Style, [before: number, after: number]> = { blend: [4, 4], wash: [4, 4], drop: [2, 0], roll: [2, 0], echo: [0, 0] }

export function restyle(t: Transition, style: Style): Transition {
  if (style === t.style) return t
  const long = (s: Style) => s === 'blend' || s === 'wash'
  const shape = shapeOf(t)
  const [before, after] = long(style) && long(t.style) ? [shape.before, shape.after] : USUAL[style]
  return { ...reshape(t, before, after), style }
}

/** Room for it in both songs: nothing before the first beat or past the last, and some of the new song left to play. */
export function possible(t: Transition, out: Analysis, into: Analysis): boolean {
  if (t.beats < 0 || t.swap < 0 || t.swap > t.beats) return false
  if (t.outBeat < 0 || t.outBeat + t.beats * t.outStep > out.grid.beats.length) return false
  const lands = t.inBeat + t.beats * t.inStep
  return t.inBeat >= 0 && lands < into.grid.beats.length && beatTime(into, lands) < into.duration - 15
}
