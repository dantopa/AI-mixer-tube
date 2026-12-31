import type { Analysis } from '../analysis/analyze.ts'
import { SAMPLE_RATE } from '../audio.ts'
import { fineNudge } from './align.ts'
import { landsAt, possible } from './edit.ts'
import { assess, candidates, plan, type Plan, type PlanFacts, type PlanRequest } from './planner.ts'
import { beatTime, compileSet, type CompiledSet, type SetSong } from './set.ts'
import type { Style, Transition } from './transition.ts'

/** What the person said about one change of song. The DJ works around it. */
export interface Wish {
  style?: Style
  /** The exact change, decided by hand: nothing about it is reconsidered. */
  fixed?: Transition
}

export interface Taste {
  /** Seconds of each song, more or less; Infinity plays them out. */
  stay: number
  /** One style for every change, or the DJ's choice. */
  style?: Style
}

export interface Direction {
  songs: SetSong[]
  transitions: Transition[]
  facts: PlanFacts[]
  set: CompiledSet
}

export const pairKey = (from: string, to: string) => `${from}>${to}`

/** Bars a song plays alone between one mix and the next, when the DJ decides and there is room for it. */
const BREATH_BARS = 8
/** A change that starts this soon (seconds) is already under way: too late to think again. */
export const COMMITTED = 1.5
/** Plans kept in mind. */
const MEMORY = 500

/** Where an outgoing song stands when its exit is thought about, in seconds of the song. */
interface Standing {
  enteredAt: number
  /** Nothing can happen before: it is still coming in, or it has already been mixed. */
  notBefore: number
  /** After its moment alone. */
  freeFrom: number
}

/**
 * Keeps a whole set planned while songs come and go, get moved, and play. Every change of song depends on where the one
 * before it lands, so the set is planned as a chain, from the part already played to the last song that is ready.
 */
export class Director {
  private readonly analyses = new Map<string, Analysis>()
  private readonly wishes = new Map<string, Wish>()
  /** Plans already thought, with the analyses they were made from: another file of a song is another song here. */
  private readonly memory = new Map<string, { out: Analysis; into: Analysis; plan: Plan }>()
  private order: string[] = []
  private taste: Taste = { stay: 120 }
  private current: Direction = empty()

  get direction(): Direction {
    return this.current
  }

  learn(id: string, analysis: Analysis): void {
    this.analyses.set(id, analysis)
  }

  forget(id: string): void {
    this.analyses.delete(id)
  }

  setOrder(ids: string[]): void {
    this.order = [...ids]
  }

  setTaste(taste: Taste): void {
    this.taste = taste
  }

  wish(from: string, to: string, wish: Wish | null): void {
    if (wish) this.wishes.set(pairKey(from, to), wish)
    else this.wishes.delete(pairKey(from, to))
  }

  /**
   * Plans everything after [playhead] (set frames) again; what has started, or is about to, stays as it was. The first song
   * can play on a sketch; for anything to be mixed into it, it has to have been heard whole.
   */
  direct(playhead: number): Direction {
    const steps = this.chain(playhead)
    let step = steps.next()
    while (!step.done) step = steps.next()
    return (this.current = step.value)
  }

  /**
   * The same thinking, one change at a time and without deciding anything. What takes long stays in mind, so [direct]
   * answers at once afterwards: for a thread that has a speaker to feed meanwhile.
   */
  *rehearse(playhead: number): Generator<void, void> {
    const steps = this.chain(playhead)
    while (!steps.next().done) yield
  }

  private *chain(playhead: number): Generator<void, Direction> {
    const songs: SetSong[] = []
    for (const id of this.order) {
      const analysis = this.analyses.get(id)
      if (!analysis || (analysis.sketch && songs.length > 0)) break
      songs.push({ id, analysis })
      if (analysis.sketch) break
    }
    const before = this.current
    const transitions: Transition[] = []
    const facts: PlanFacts[] = []
    const playing = playingIndex(before.set, playhead)
    for (let i = 0; i + 1 < songs.length; i++) {
      const out = songs[i]
      const into = songs[i + 1]
      const span = before.set.spans[i + 1]
      const same = before.songs[i]?.id === out.id && before.songs[i + 1]?.id === into.id
      const started = same && span !== undefined && span.enters < playhead + COMMITTED * SAMPLE_RATE
      if (started) {
        transitions.push(before.transitions[i])
        facts.push(before.facts[i])
        continue
      }
      const at = standing(transitions[i - 1], out.analysis)
      // Nothing can be asked to have started in the past.
      if (i === playing && before.songs[i]?.id === out.id && playhead > 0)
        at.notBefore = Math.max(at.notBefore, sourceTime(before.set, i, playhead) + COMMITTED + 0.5)
      at.freeFrom = Math.max(at.freeFrom, at.notBefore)
      const wish = this.wishes.get(pairKey(out.id, into.id))
      const byHand = wish?.fixed && possible(wish.fixed, out.analysis, into.analysis, at.notBefore) ? wish.fixed : null
      const found = byHand
        ? { transition: byHand, facts: assess(out.analysis, into.analysis, byHand) }
        : this.think(out, into, at, wish, transitions)
      transitions.push(found.transition)
      facts.push(found.facts)
      yield
    }
    return { songs, transitions, facts, set: compileSet(songs, transitions) }
  }

  /**
   * Leaves the song playing at [playhead] at the first good moment from now, and tells which change that is and how it was
   * decided. Null when there is nothing to mix into, or the change is already happening.
   */
  mixNow(playhead: number): { from: string; to: string; wish: Wish } | null {
    const { songs, set, transitions } = this.current
    const i = playingIndex(set, playhead)
    const next = set.spans[i + 1]
    if (i < 0 || !next || next.enters < playhead + COMMITTED * SAMPLE_RATE) return null
    const out = songs[i]
    const into = songs[i + 1]
    const heard = sourceTime(set, i, playhead)
    const { enteredAt } = standing(transitions[i - 1], out.analysis)
    const soon = plan({
      out: out.analysis,
      in: into.analysis,
      // Two bars to get ready: the change itself may then start on the next line.
      freeFrom: heard + COMMITTED + 1,
      enteredAt,
      stay: Math.max(1, heard - enteredAt + 12),
      style: this.wishes.get(pairKey(out.id, into.id))?.style ?? this.taste.style,
      recent: recentStyles(transitions.slice(0, i)),
      atOnce: true,
    })
    soon.transition.nudge = fineNudge(out.analysis, into.analysis, soon.transition)
    const wish: Wish = { fixed: soon.transition }
    this.wish(out.id, into.id, wish)
    return { from: out.id, to: into.id, wish }
  }

  /** Other ways of going from song [i] to the next, best first, the one in use left out. */
  others(i: number): Plan[] {
    const { songs, transitions } = this.current
    const [out, into] = [songs[i], songs[i + 1]]
    if (!out || !into || into.analysis.sketch) return []
    const now = transitions[i]
    const swapOf = (t: Transition) => t.outBeat + t.swap * t.outStep
    return candidates(
      {
        out: out.analysis,
        in: into.analysis,
        ...standing(transitions[i - 1], out.analysis),
        stay: this.taste.stay,
        recent: recentStyles(transitions.slice(0, i)),
      },
      8,
    )
      .filter(
        ({ transition: t }) =>
          t.style !== now.style || swapOf(t) !== swapOf(now) || t.inBeat + t.swap * t.inStep !== now.inBeat + now.swap * now.inStep,
      )
      .map((p) => ({ ...p, transition: { ...p.transition, nudge: fineNudge(out.analysis, into.analysis, p.transition) } }))
  }

  private think(out: SetSong, into: SetSong, at: Standing, wish: Wish | undefined, sofar: Transition[]): Plan {
    const style = wish?.style ?? this.taste.style
    const recent = recentStyles(sofar)
    const key = [
      out.id,
      into.id,
      at.enteredAt.toFixed(2),
      at.notBefore.toFixed(2),
      at.freeFrom.toFixed(2),
      this.taste.stay,
      style ?? '',
      recent.join(),
    ].join('|')
    const known = this.memory.get(key)
    if (known?.out === out.analysis && known.into === into.analysis) return known.plan
    const request: PlanRequest = { out: out.analysis, in: into.analysis, ...at, stay: this.taste.stay, style, recent }
    const found = plan(request)
    found.transition.nudge = fineNudge(out.analysis, into.analysis, found.transition)
    this.memory.set(key, { out: out.analysis, into: into.analysis, plan: found })
    if (this.memory.size > MEMORY) this.memory.delete(this.memory.keys().next().value!)
    return found
  }
}

const empty = (): Direction => ({
  songs: [],
  transitions: [],
  facts: [],
  set: { timeline: { clips: [], length: 0 }, spans: [], clocks: [] },
})

const recentStyles = (t: Transition[]): Style[] =>
  t
    .slice(-4)
    .reverse()
    .map((x) => x.style)

/** [t]: the change that brought the song in; undefined for the first one. */
function standing(t: Transition | undefined, song: Analysis): Standing {
  if (!t) return { enteredAt: 0, notBefore: 0, freeFrom: 0 }
  const rested = t.inBeat + (t.beats + BREATH_BARS * song.grid.beatsPerBar) * t.inStep
  return { enteredAt: beatTime(song, t.inBeat), notBefore: landsAt(t, song), freeFrom: beatTime(song, rested) }
}

/** Index of the song that leads at set frame [at]: the incoming one from the moment the mix is over. */
export function playingIndex(set: CompiledSet, at: number): number {
  let i = -1
  for (let k = 0; k < set.spans.length; k++) if (set.spans[k].alone <= at || k === 0) i = k
  return i
}

/** Seconds of song [i] heard at set frame [at]. */
export function sourceTime(set: CompiledSet, i: number, at: number): number {
  const clip = set.timeline.clips[i]
  let s = clip.segments[0]
  for (const x of clip.segments) if (x.at <= at) s = x
  return (s.from + ((at - s.at) * s.span) / s.length) / SAMPLE_RATE
}

/** Set frame at which song [i] plays its second [time]: [sourceTime] the other way round. */
export function setFrame(set: CompiledSet, i: number, time: number): number {
  const { segments } = set.timeline.clips[i]
  const from = time * SAMPLE_RATE
  // A roll plays the same stretch more than once: the first time.
  const s = segments.find((x) => from < x.from + x.span) ?? segments[segments.length - 1]
  return s.at + ((from - s.from) * s.length) / s.span
}
