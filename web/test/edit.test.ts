import { beforeAll, describe, expect, it } from 'vitest'
import type { Analysis } from '../src/core/analysis/analyze.ts'
import { Director } from '../src/core/mix/director.ts'
import { moveIn, moveOut, possible, reshape, restyle, shapeOf } from '../src/core/mix/edit.ts'
import { assess } from '../src/core/mix/planner.ts'
import { beatTime } from '../src/core/mix/set.ts'
import type { Transition } from '../src/core/mix/transition.ts'
import { playSong } from './fixtures/band.ts'
import { analysisOf } from './fixtures/known.ts'

const base: Transition = { style: 'blend', outBeat: 96, inBeat: 16, beats: 32, swap: 16, outStep: 1, inStep: 2, nudge: 0.004 }
/** Beats of both songs where the hands change. */
const hands = (t: Transition) => [t.outBeat + t.swap * t.outStep, t.inBeat + t.swap * t.inStep]

describe('changes made by hand', () => {
  it('move one song and leave the other where it was', () => {
    expect(hands(moveOut(base, 8))).toEqual([hands(base)[0] + 32, hands(base)[1]])
    expect(hands(moveIn(base, -1))).toEqual([hands(base)[0], hands(base)[1] - 8])
    // A nudge belongs to two particular bars: elsewhere it has to be measured again.
    expect(moveOut(base, 1).nudge).toBe(0)
  })

  it('change length and style around the same change of hands', () => {
    for (const t of [reshape(base, 2, 8), reshape(base, 8, 8), restyle(base, 'wash'), restyle(base, 'drop'), restyle(base, 'roll'), restyle(base, 'echo'), restyle(restyle(base, 'echo'), 'blend')]) expect(hands(t)).toEqual(hands(base))
    expect(shapeOf(reshape(base, 2, 8))).toEqual({ before: 2, after: 8 })
    expect(shapeOf(restyle(base, 'drop'))).toEqual({ before: 2, after: 0 })
    expect(shapeOf(restyle(reshape(base, 8, 4), 'wash'))).toEqual({ before: 8, after: 4 })
  })

  describe('in a set', () => {
    let a: Analysis
    let b: Analysis
    let dj: Director
    beforeAll(() => {
      a = analysisOf(playSong({ bpm: 96, seed: 3, arrangement: [['intro', 8], ['verse', 16], ['chorus', 16], ['outro', 8]] }))
      b = analysisOf(playSong({ bpm: 97, seed: 8, root: 5, arrangement: [['intro', 8], ['verse', 16], ['chorus', 16]] }))
      dj = new Director()
      dj.learn('a', a)
      dj.learn('b', b)
      dj.setOrder(['a', 'b'])
    })

    it('are played as they are, and judged for what they are', () => {
      const mine = reshape(moveOut(dj.direct(0).transitions[0], -3), 2, 2)
      dj.wish('a', 'b', { fixed: mine })
      const { transitions, facts, set } = dj.direct(0)
      expect(transitions[0]).toEqual(mine)
      expect(set.spans[1].enters / 44_100).toBeCloseTo(beatTime(a, mine.outBeat), 1)
      expect(facts[0].onPhrase).toBe(false)
      dj.wish('a', 'b', null)
      expect(dj.direct(0).facts[0].onPhrase).toBe(true)
    })

    it('are judged like the DJ judges its own', () => {
      const own = dj.direct(0)
      const again = assess(a, b, own.transitions[0])
      expect(again.hole).toBeCloseTo(own.facts[0].hole, 6)
      expect(again.bassless).toBeCloseTo(own.facts[0].bassless, 6)
      expect(again.tempoChange).toBeCloseTo(own.facts[0].tempoChange, 6)
    })

    it('are refused where a song ends or has not begun', () => {
      const t = dj.direct(0).transitions[0]
      expect(possible(t, a, b)).toBe(true)
      expect(possible(moveOut(t, 200), a, b)).toBe(false)
      expect(possible(moveIn(t, -200), a, b)).toBe(false)
      expect(possible(moveIn(t, 34), a, b)).toBe(false)
    })

    it('can start from another idea of the DJ', () => {
      const now = dj.direct(0).transitions[0]
      const others = dj.others(0)
      expect(others.length).toBeGreaterThan(2)
      for (const { transition } of others) {
        expect(possible(transition, a, b)).toBe(true)
        expect([transition.style, ...hands(transition)]).not.toEqual([now.style, ...hands(now)])
      }
    })
  })
})
