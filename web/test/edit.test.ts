import { beforeAll, describe, expect, it } from 'vitest'
import type { Analysis } from '../src/core/analysis/analyze.ts'
import { Director } from '../src/core/mix/director.ts'
import { landsAt, moveIn, moveOut, possible, reshape, restyle, shapeOf } from '../src/core/mix/edit.ts'
import { assess } from '../src/core/mix/planner.ts'
import { beatTime } from '../src/core/mix/set.ts'
import type { Transition } from '../src/core/mix/transition.ts'
import { playSong } from './fixtures/band.ts'
import { analysisOf } from './fixtures/known.ts'

const base: Transition = { style: 'blend', outBeat: 96, inBeat: 16, beats: 32, swap: 16, perBar: 4, outStep: 1, inStep: 2, nudge: 0.004 }
/** Beats of both songs where the hands change. */
const hands = (t: Transition) => [t.outBeat + t.swap * t.outStep, t.inBeat + t.swap * t.inStep]
const song = playSong({ bpm: 96, seed: 3 })

describe('changes made by hand', () => {
  it('move one song and leave the other where it was', () => {
    const straight = analysisOf(song)
    expect(hands(moveOut(base, 8, straight))).toEqual([hands(base)[0] + 32, hands(base)[1]])
    expect(hands(moveIn(base, -1, straight))).toEqual([hands(base)[0], hands(base)[1] - 8])
    // A nudge belongs to two particular bars: elsewhere it has to be measured again.
    expect(moveOut(base, 1, straight).nudge).toBe(0)
  })

  it('go from the 1 of a bar to the 1 of another, whatever the song counts', () => {
    // Beat 120 comes twice: from there on every bar line is one beat later.
    const dropped = analysisOf(song, (i) => (i < 121 ? i : i - 1) % 4)
    const waltz = analysisOf(song, (i) => i % 3, 3)
    const three: Transition = { ...base, outBeat: 96, inBeat: 12, beats: 12, swap: 6, perBar: 3, inStep: 1 }
    for (let n = -6; n <= 12; n++) {
      expect(dropped.grid.position[hands(moveOut(base, n, dropped))[0]]).toBe(0)
      expect(waltz.grid.position[hands(moveOut(three, n, waltz))[0]]).toBe(0)
      if (n >= -4) expect(waltz.grid.position[hands(moveIn(three, n, waltz))[1]]).toBe(0)
    }
    expect(shapeOf(reshape(three, 1, 3))).toEqual({ before: 1, after: 3 })
    expect(reshape(three, 1, 3).beats).toBe(12)
  })

  it('change length and style around the same change of hands', () => {
    for (const t of [reshape(base, 2, 8), reshape(base, 8, 8), restyle(base, 'cut'), restyle(restyle(base, 'cut'), 'blend')])
      expect(hands(t)).toEqual(hands(base))
    expect(shapeOf(reshape(base, 2, 8))).toEqual({ before: 2, after: 8 })
    expect(shapeOf(restyle(base, 'cut'))).toEqual({ before: 0, after: 0 })
    // A loop lasts as long as it is needed, and stays where it was.
    const round = { ...base, loop: -2 * base.perBar }
    expect(reshape(round, 4, 8).loop).toBe(round.loop)
    expect(reshape(round, 1, 8).loop).toBeUndefined()
    expect(moveOut(round, 1, analysisOf(song)).loop).toBeUndefined()
  })

  describe('in a set', () => {
    let a: Analysis
    let b: Analysis
    let dj: Director
    beforeAll(() => {
      a = analysisOf(
        playSong({
          bpm: 96,
          seed: 3,
          arrangement: [
            ['intro', 8],
            ['verse', 16],
            ['chorus', 16],
            ['outro', 8],
          ],
        }),
      )
      b = analysisOf(
        playSong({
          bpm: 97,
          seed: 8,
          root: 5,
          arrangement: [
            ['intro', 8],
            ['verse', 16],
            ['chorus', 16],
          ],
        }),
      )
      dj = new Director()
      dj.learn('a', a)
      dj.learn('b', b)
      dj.setOrder(['a', 'b'])
    })

    it('are played as they are, and judged for what they are', () => {
      const mine = reshape(moveOut(dj.direct(0).transitions[0], -3, a), 2, 2)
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
      expect(possible(moveOut(t, 200, a), a, b)).toBe(false)
      expect(possible(moveIn(t, -200, b), a, b)).toBe(false)
      expect(possible(moveIn(t, 34, b), a, b)).toBe(false)
      // Nor before the song has finished coming in itself.
      const brought: Transition = { ...t, inBeat: t.outBeat, beats: 16, inStep: 1 }
      expect(possible(t, a, b, landsAt(brought, a))).toBe(false)
    })

    it('are honoured all the way back to where the song has just come in', () => {
      const three = new Director()
      const c = analysisOf(playSong({ bpm: 95, seed: 4, root: 2 }))
      for (const [id, x] of [
        ['a', a],
        ['b', b],
        ['c', c],
      ] as const)
        three.learn(id, x)
      three.setOrder(['a', 'b', 'c'])
      const before = three.direct(0).transitions[0]
      let t = three.direct(0).transitions[1]
      let bars = 0
      for (;;) {
        const next = moveOut(t, -1, b)
        if (!possible(next, b, c, landsAt(before, b))) break
        three.wish('b', 'c', { fixed: next })
        expect(three.direct(0).transitions[1]).toEqual(next)
        t = next
        bars++
      }
      expect(bars).toBeGreaterThanOrEqual(10)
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
