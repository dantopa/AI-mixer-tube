import type { Analysis } from '../analysis/analyze.ts'
import { SAMPLE_RATE } from '../audio.ts'
import { fineNudge } from './align.ts'
import { possible } from './edit.ts'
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

/** Bars a song plays alone, at the very least, between one mix and the next. */
const BREATH_BARS = 8
/** A change that starts this soon (seconds) is already under way: too late to think again. */
const COMMITTED = 1.5

/**
 * Keeps a whole set planned while songs come and go, get moved, and play. Every change of song depends on where the one
 * before it lands, so the set is planned as a chain, from the part already played to the last song that is ready.
 */
export class Director {
  private readonly analyses = new Map<string, Analysis>()
  private readonly wishes = new Map<string, Wish>()
  private readonly memory = new Map<string, Plan>()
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
    let enteredAt = 0
    let freeFrom = 0
    const playing = playingIndex(before.set, playhead)
    for (let i = 0; i + 1 < songs.length; i++) {
      const out = songs[i]
      // Nothing can be asked to have started in the past.
      if (i === playing && before.songs[i]?.id === out.id && playhead > 0) freeFrom = Math.max(freeFrom, sourceTime(before.set, i, playhead) + COMMITTED + 0.5)
      const into = songs[i + 1]
      const span = before.set.spans[i + 1]
      const same = before.songs[i]?.id === out.id && before.songs[i + 1]?.id === into.id
      const started = same && span !== undefined && span.enters < playhead + COMMITTED * SAMPLE_RATE
      if (started) {
        transitions.push(before.transitions[i])
        facts.push(before.facts[i])
      } else {
        const wish = this.wishes.get(pairKey(out.id, into.id))
        const byHand = wish?.fixed && fits(wish.fixed, out.analysis, into.analysis, freeFrom) ? wish.fixed : null
        const found = byHand ? { transition: byHand, facts: assess(out.analysis, into.analysis, byHand) } : this.think(out, into, enteredAt, freeFrom, wish, transitions)
        transitions.push(found.transition)
        facts.push(found.facts)
      }
      const t = transitions[i]
      enteredAt = beatTime(into.analysis, t.inBeat)
      freeFrom = beatTime(into.analysis, t.inBeat + (t.beats + BREATH_BARS * into.analysis.grid.beatsPerBar) * t.inStep)
    }
    return (this.current = { songs, transitions, facts, set: compileSet(songs, transitions) })
  }

  /**
   * Leaves the song playing at [playhead] at the first good moment from now. Returns false when there is nothing to mix
   * into, or the change is already happening.
   */
  mixNow(playhead: number): boolean {
    const { songs, set, transitions } = this.current
    const i = playingIndex(set, playhead)
    const next = set.spans[i + 1]
    if (i < 0 || !next || next.enters < playhead + COMMITTED * SAMPLE_RATE) return false
    const out = songs[i]
    const into = songs[i + 1]
    const heard = sourceTime(set, i, playhead)
    const entered = i > 0 ? beatTime(out.analysis, transitions[i - 1].inBeat) : 0
    const soon = plan({
      out: out.analysis,
      in: into.analysis,
      // Two bars to get ready: the change itself may then start on the next line.
      freeFrom: heard + 2.5,
      enteredAt: entered,
      stay: Math.max(1, heard - entered + 12),
      style: this.wishes.get(pairKey(out.id, into.id))?.style ?? this.taste.style,
      recent: recentStyles(transitions.slice(0, i)),
    })
    soon.transition.nudge = fineNudge(out.analysis, into.analysis, soon.transition)
    this.wish(out.id, into.id, { fixed: soon.transition })
    this.memory.set(memoryKey(out, into, 'now'), soon)
    return true
  }

  /** Other ways of going from song [i] to the next, best first, the one in use left out. */
  others(i: number): Plan[] {
    const { songs, transitions } = this.current
    const [out, into] = [songs[i], songs[i + 1]]
    if (!out || !into || into.analysis.sketch) return []
    const before = transitions[i - 1]
    const enteredAt = before ? beatTime(out.analysis, before.inBeat) : 0
    const freeFrom = before ? beatTime(out.analysis, before.inBeat + (before.beats + BREATH_BARS * out.analysis.grid.beatsPerBar) * before.inStep) : 0
    const now = transitions[i]
    const swapOf = (t: Transition) => t.outBeat + t.swap * t.outStep
    return candidates({ out: out.analysis, in: into.analysis, enteredAt, freeFrom, stay: this.taste.stay, recent: recentStyles(transitions.slice(0, i)) }, 8)
      .filter(({ transition: t }) => t.style !== now.style || swapOf(t) !== swapOf(now) || t.inBeat + t.swap * t.inStep !== now.inBeat + now.swap * now.inStep)
      .map((p) => ({ ...p, transition: { ...p.transition, nudge: fineNudge(out.analysis, into.analysis, p.transition) } }))
  }

  private think(out: SetSong, into: SetSong, enteredAt: number, freeFrom: number, wish: Wish | undefined, sofar: Transition[]): Plan {
    const style = wish?.style ?? this.taste.style
    const recent = recentStyles(sofar)
    const key = memoryKey(out, into, enteredAt.toFixed(2), freeFrom.toFixed(2), String(this.taste.stay), style ?? '', recent.join())
    let known = this.memory.get(key)
    if (!known) {
      const request: PlanRequest = { out: out.analysis, in: into.analysis, enteredAt, freeFrom, stay: this.taste.stay, style, recent }
      known = plan(request)
      known.transition.nudge = fineNudge(out.analysis, into.analysis, known.transition)
      if (this.memory.size > 500) this.memory.clear()
      this.memory.set(key, known)
    }
    return known
  }
}

const empty = (): Direction => ({ songs: [], transitions: [], facts: [], set: { timeline: { clips: [], length: 0 }, spans: [], clocks: [] } })

const memoryKey = (out: SetSong, into: SetSong, ...rest: string[]) => [out.id, into.id, ...rest].join('|')

const recentStyles = (t: Transition[]): Style[] => t.slice(-4).reverse().map((x) => x.style)

/** A hand-made change still makes sense when the songs around it have not eaten its beginning. */
const fits = (t: Transition, out: Analysis, into: Analysis, freeFrom: number) => beatTime(out, t.outBeat) >= freeFrom - 0.05 && possible(t, out, into)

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
