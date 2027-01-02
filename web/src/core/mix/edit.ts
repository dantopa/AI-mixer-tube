import type { Analysis } from '../analysis/analyze.ts'
import { beatTime } from './set.ts'
import { STYLES, type Style, type Transition } from './transition.ts'

/**
 * Changes made by hand to a change of song. The moment that matters is the bar where the songs change hands: length and
 * style are changed around it, and moving a song moves only that song.
 */

/** Bars the two play together before and after changing hands. */
export function shapeOf(t: Transition): { before: number; after: number } {
  return { before: t.swap / t.perBar, after: (t.beats - t.swap) / t.perBar }
}

/** The outgoing song leaves [bars] later (or earlier, when negative) in its own music. */
export function moveOut(t: Transition, bars: number, out: Analysis): Transition {
  return { ...t, outBeat: t.outBeat + beatsTo(out, t.outBeat + t.swap * t.outStep, bars * t.outStep), nudge: 0, loop: undefined }
}

/** The incoming song comes in from [bars] later in its own music. */
export function moveIn(t: Transition, bars: number, into: Analysis): Transition {
  return { ...t, inBeat: t.inBeat + beatsTo(into, t.inBeat + t.swap * t.inStep, bars * t.inStep), nudge: 0 }
}

/** Beats from one bar line of a song to the one [bars] away: along its real lines, since a band may drop a beat. */
function beatsTo(song: Analysis, beat: number, bars: number): number {
  const { beat: lines, count } = song.bars
  let here = 0
  for (let i = 1; i <= count; i++) if (Math.abs(lines[i] - beat) < Math.abs(lines[here] - beat)) here = i
  const there = Math.min(count, Math.max(0, here + bars))
  return lines[there] - lines[here] + (here + bars - there) * song.grid.beatsPerBar
}

/** Other lengths, with the hands changing at the same place of both songs. */
export function reshape(t: Transition, before: number, after: number): Transition {
  const by = t.swap - before * t.perBar
  return {
    ...t,
    outBeat: t.outBeat + by * t.outStep,
    inBeat: t.inBeat + by * t.inStep,
    beats: (before + after) * t.perBar,
    swap: before * t.perBar,
    loop: t.loop && t.loop < after * t.perBar && -t.loop <= before * t.perBar ? t.loop : undefined,
  }
}

/** Bars around the change of hands, when it comes from the other style. */
const USUAL: Record<Style, [before: number, after: number]> = { blend: [4, 4], cut: [0, 0] }

export function restyle(t: Transition, style: Style): Transition {
  if (style === t.style) return t
  const [before, after] = USUAL[style]
  return { ...reshape(t, before, after), style }
}

/** Second of a song at which its own entrance is over, [t] being the change that brought it in: it cannot leave before. */
export const landsAt = (t: Transition | undefined, song: Analysis) => (t ? beatTime(song, t.inBeat + t.beats * t.inStep) : 0)

/**
 * Room for it in both songs: nothing before second [from] of the outgoing one or past its last beat, and some of the new
 * song left to play.
 */
export function possible(t: Transition, out: Analysis, into: Analysis, from = 0): boolean {
  // A change kept from another version, done in a way that is no more.
  if (!STYLES.includes(t.style)) return false
  if (t.beats < 0 || t.swap < 0 || t.swap > t.beats) return false
  // To go together they have to count the same, and to have something to count.
  if (t.beats > 0 && (out.beatless || into.beatless || out.grid.beatsPerBar !== into.grid.beatsPerBar)) return false
  if (
    t.outBeat < 0 ||
    beatTime(out, t.outBeat) < from - 0.05 ||
    t.outBeat + (t.loop ? t.swap + Math.max(0, t.loop) : t.beats) * t.outStep > out.grid.beats.length
  )
    return false
  const lands = t.inBeat + t.beats * t.inStep
  return t.inBeat >= 0 && lands < into.grid.beats.length && beatTime(into, lands) < into.duration - 15
}

/** Whether two changes would sound the same. */
export function sameChange(a: Transition, b: Transition): boolean {
  return (
    a.style === b.style &&
    a.outBeat === b.outBeat &&
    a.inBeat === b.inBeat &&
    a.beats === b.beats &&
    a.swap === b.swap &&
    a.loop === b.loop &&
    a.nudge === b.nudge
  )
}
