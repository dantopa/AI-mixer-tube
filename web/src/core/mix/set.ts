import type { Analysis } from '../analysis/analyze.ts'
import { SAMPLE_RATE } from '../audio.ts'
import { Curve } from '../engine/curve.ts'
import { OPEN, type Clip, type Knobs, type Segment, type SetTimeline } from '../engine/timeline.ts'
import { MixClock, movesOf, outPattern, type Transition } from './transition.ts'

/** A song in the set, in playing order. */
export interface SetSong {
  id: string
  analysis: Analysis
}

export interface CompiledSet {
  timeline: SetTimeline
  /** Per song: set frame where it is alone, and where it starts being mixed out (or ends). */
  spans: { enters: number; alone: number; leaves: number; ends: number }[]
  clocks: MixClock[]
}

/** Loudness every song is brought to (LUFS), and how far its peaks may go over full scale before the limiter. */
export const TARGET_LUFS = -12
const PEAK_ROOM = 1.35

/** A song is let in this many frames before its first beat, so that the attack of the kick is whole. */
const PICKUP = 1024

export const levelOf = (a: Analysis) => Math.min(10 ** ((TARGET_LUFS - a.loudness) / 20), PEAK_ROOM / Math.max(a.peak, 0.05))

const frames = (seconds: number) => seconds * SAMPLE_RATE

/** Time of beat [i] of a song's grid, fractional and beyond its ends too. */
export function beatTime(a: Analysis, i: number): number {
  const b = a.grid.beats
  const last = b.length - 1
  const k = Math.min(last - 1, Math.max(0, Math.floor(i)))
  return b[k] + (i - k) * (b[k + 1] - b[k])
}

/** The beat of a song's grid (fractional, beyond its ends too) that falls on second [time]. */
export function beatAt(a: Analysis, time: number): number {
  const b = a.grid.beats
  let lo = 0
  let hi = b.length - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (b[mid] <= time) lo = mid
    else hi = mid - 1
  }
  return lo + (time - b[lo]) / (b[lo + 1] - b[lo])
}

/** Beats of a mix's clock the incoming song takes to go back to its own speed, once it is alone: about 40 seconds. */
const HOMEWARD = 64

/**
 * Lays a list of songs and the changes between them on one timeline.
 *
 * The dance does not change speed while two songs play: both follow the tempo of the one that was already on. The new one
 * goes back to its own little by little once it is alone, and from there on it plays untouched. If its turn to leave comes
 * before it is back, the next mix holds the speed it has by then: there is never a step.
 */
export function compileSet(songs: SetSong[], transitions: Transition[]): CompiledSet {
  const clips: Clip[] = []
  const spans: CompiledSet['spans'] = []
  const clocks: MixClock[] = []
  /** Set frame and source frame from which the current song runs alone. */
  let alone = 0
  let source = 0
  /** How much longer than its own the beats of the current song are when it is left alone, and in how many it gets over it. */
  let held = { stretch: 1, beats: 0 }
  let entry: { segments: Segment[]; knobs: Partial<Knobs>; start: number } = { segments: [], knobs: {}, start: 0 }

  songs.forEach((song, i) => {
    const { analysis } = song
    const t = i + 1 < songs.length ? transitions[i] : undefined
    const segments = [...entry.segments]
    let end: number
    let knobs = entry.knobs
    let echo: Clip['echo']
    let leaves: number
    const enters = entry.start
    const until = t ? Math.round(frames(beatTime(analysis, t.outBeat))) : Math.round(frames(analysis.duration))
    const road = homeward(analysis, alone, source, until, held)
    segments.push(...road.segments)

    if (!t) {
      end = road.at
      leaves = end
      spans.push({ enters, alone, leaves, ends: end })
    } else {
      const next = songs[i + 1].analysis
      const outAt = (b: number) => frames(beatTime(analysis, t.outBeat + b * t.outStep))
      const inAt = (b: number) => frames(beatTime(next, t.inBeat + b * t.inStep) + t.nudge)
      const begins = road.at
      const clock = steady(t.beats, begins, road.stretch, outAt)
      clocks.push(clock)
      const moves = movesOf(t, clock)
      leaves = begins
      const last = Math.round(clock.frame(t.beats))
      if (road.stretch === 1 && t.style !== 'roll') {
        // At its own speed it is still a copy, in one piece and on whole frames.
        if (last > begins) segments.push({ at: begins, length: last - begins, from: until, span: last - begins })
      } else {
        for (const [from, to, src] of outPattern(t))
          segments.push({
            at: clock.frame(from),
            length: clock.frame(to) - clock.frame(from),
            from: outAt(src),
            span: outAt(src + to - from) - outAt(src),
          })
      }
      end = last
      knobs = { ...joined(entry.knobs, moves.out, begins) }
      echo = moves.echo
      spans.push({ enters, alone, leaves, ends: end })

      // The incoming song: a pickup, the beats of the mix, and from there on its own speed.
      const first = inAt(0)
      const pickup = Math.min(PICKUP, Math.max(0, Math.floor(first)))
      const own: Segment[] = pickup > 0 ? [{ at: begins - pickup, length: pickup, from: first - pickup, span: pickup }] : []
      for (let b = 0; b < t.beats; b++)
        own.push({ at: clock.frame(b), length: clock.frame(b + 1) - clock.frame(b), from: inAt(b), span: inAt(b + 1) - inAt(b) })
      alone = end
      source = Math.round(inAt(t.beats))
      held =
        t.beats === 0
          ? { stretch: 1, beats: 0 }
          : { stretch: (clock.frame(t.beats) - clock.frame(0)) / (inAt(t.beats) - inAt(0)), beats: HOMEWARD * t.inStep }
      entry = { segments: own, knobs: moves.in, start: begins - pickup }
    }

    clips.push({ track: song.id, start: enters, end, segments, gain: levelOf(analysis), knobs: { ...neutral(), ...knobs }, echo })
  })
  const length = clips.reduce((max, c) => Math.max(max, c.end), 0)
  return { timeline: { clips, length }, spans, clocks }
}

/** A song alone, from source frame [from] to [until]: first the way back to its own speed, beat by beat, then as it is. */
function homeward(a: Analysis, at: number, from: number, until: number, held: { stretch: number; beats: number }) {
  const segments: Segment[] = []
  let stretch = 1
  if (held.beats > 0 && Math.abs(held.stretch - 1) > 1e-4) {
    const first = beatAt(a, from / SAMPLE_RATE)
    for (let b = 0; b < held.beats; b++) {
      const x = (b + 0.5) / held.beats
      stretch = held.stretch ** (1 - x * x * (3 - 2 * x))
      if (from >= until) return { segments, at: Math.round(at), stretch }
      const to = Math.min(until, frames(beatTime(a, first + b + 1)))
      if (to <= from) continue
      segments.push({ at, length: (to - from) * stretch, from, span: to - from })
      at += (to - from) * stretch
      from = to
    }
    stretch = 1
    // Whole frames from here on: what plays at its own speed is copied as it is.
    const last = segments.at(-1)
    if (last) {
      last.length = Math.round(at) - last.at
      last.span = Math.round(from) - last.from
    }
    at = Math.round(at)
    from = Math.round(from)
  }
  if (until > from) {
    segments.push({ at, length: until - from, from, span: until - from })
    at += until - from
  }
  return { segments, at, stretch }
}

/** One clock for both songs: the beats of the one that was on, as long as it was playing them. */
function steady(beats: number, begins: number, stretch: number, outAt: (b: number) => number): MixClock {
  if (beats === 0) return new MixClock(Float64Array.of(begins, begins + (outAt(0) - outAt(-1)) * stretch))
  const at = Float64Array.from({ length: beats + 1 }, (_, b) => begins + (outAt(b) - outAt(0)) * stretch)
  at[beats] = Math.round(at[beats])
  return new MixClock(at)
}

const neutral = (): Knobs => ({
  fader: Curve.flat(1),
  low: Curve.flat(1),
  mid: Curve.flat(1),
  high: Curve.flat(1),
  highpass: Curve.flat(OPEN.highpass),
  lowpass: Curve.flat(OPEN.lowpass),
  send: Curve.flat(0),
})

/** A song's knobs over its whole life: how it came in, and from [from] on, how it goes out. */
function joined(entry: Partial<Knobs>, exit: Partial<Knobs>, from: number): Partial<Knobs> {
  const out: Partial<Knobs> = { ...entry }
  for (const key of Object.keys(exit) as (keyof Knobs)[]) {
    const a = entry[key]
    const b = exit[key]
    if (!b) continue
    if (!a) {
      out[key] = b
      continue
    }
    const before = a.points.filter((p) => p.at < from)
    out[key] = new Curve([
      ...before,
      { at: from - 1, value: a.value(from - 1), shape: 'line' },
      ...b.points.map((p) => (p.at < from ? { ...p, at: from } : p)),
    ])
  }
  return out
}
