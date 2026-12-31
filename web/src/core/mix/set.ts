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

/**
 * Lays a list of songs and the changes between them on one timeline.
 *
 * During a mix both songs follow one clock whose tempo slides from the outgoing song's to the incoming one's. So each song
 * plays alone at exactly its own speed, untouched, and is bent the most when it is the least heard.
 */
export function compileSet(songs: SetSong[], transitions: Transition[]): CompiledSet {
  const clips: Clip[] = []
  const spans: CompiledSet['spans'] = []
  const clocks: MixClock[] = []
  /** Set frame and source frame from which the current song runs alone. */
  let alone = 0
  let source = 0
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

    if (!t) {
      end = alone + Math.round(frames(analysis.duration)) - source
      leaves = end
      segments.push({ at: alone, length: end - alone, from: source, span: end - alone })
      spans.push({ enters, alone, leaves, ends: end })
    } else {
      const next = songs[i + 1].analysis
      const outAt = (b: number) => frames(beatTime(analysis, t.outBeat + b * t.outStep))
      const inAt = (b: number) => frames(beatTime(next, t.inBeat + b * t.inStep) + t.nudge)
      const begins = alone + Math.round(outAt(0)) - source
      const clock = slide(t.beats, begins, outAt, inAt)
      clocks.push(clock)
      const moves = movesOf(t, clock)
      leaves = begins
      if (begins > alone) segments.push({ at: alone, length: begins - alone, from: source, span: begins - alone })
      for (const [from, to, src] of outPattern(t))
        segments.push({
          at: clock.frame(from),
          length: clock.frame(to) - clock.frame(from),
          from: outAt(src),
          span: outAt(src + to - from) - outAt(src),
        })
      end = Math.round(clock.frame(t.beats))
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
      entry = { segments: own, knobs: moves.in, start: begins - pickup }
    }

    clips.push({ track: song.id, start: enters, end, segments, gain: levelOf(analysis), knobs: { ...neutral(), ...knobs }, echo })
  })
  const length = clips.reduce((max, c) => Math.max(max, c.end), 0)
  return { timeline: { clips, length }, spans, clocks }
}

/** One clock for both songs: beat by beat, the length goes from the outgoing song's to the incoming one's. */
function slide(beats: number, begins: number, outAt: (b: number) => number, inAt: (b: number) => number): MixClock {
  if (beats === 0) return new MixClock(Float64Array.of(begins, begins + outAt(0) - outAt(-1)))
  const at = new Float64Array(beats + 1)
  at[0] = begins
  for (let b = 0; b < beats; b++) {
    const x = beats === 1 ? 0.5 : b / (beats - 1)
    const w = x * x * (3 - 2 * x)
    const a = outAt(b + 1) - outAt(b)
    const c = inAt(b + 1) - inAt(b)
    at[b + 1] = at[b] + a ** (1 - w) * c ** w
  }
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
