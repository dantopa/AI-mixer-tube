import { describe, expect, it } from 'vitest'
import { bestOrder } from '../src/core/mix/order.ts'
import { tempoGap, tempoSteps } from '../src/core/mix/planner.ts'
import { rng } from './fixtures/band.ts'

const total = (o: number[], cost: (a: number, b: number) => number) => o.slice(1).reduce((s, x, i) => s + cost(o[i], x), 0)

describe('ordering a set', () => {
  it('groups tempos instead of bouncing between them', () => {
    const bpm = [97, 125, 97.5, 122, 108, 102]
    const order = bestOrder(bpm.length, (a, b) => Math.abs(Math.log(bpm[a] / bpm[b])), 0)
    expect(order.map((i) => bpm[i])).toEqual([97, 97.5, 102, 108, 122, 125])
  })

  it('keeps the song that is already playing first', () => {
    for (const n of [5, 20]) {
      const r = rng(n)
      const c = Array.from({ length: n * n }, () => r())
      const order = bestOrder(n, (a, b) => c[a * n + b], 3)
      expect(order[0]).toBe(3)
      expect([...order].sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i))
    }
  })

  it('gets close to the exact answer when there are too many songs for it', () => {
    // Songs on a line: the best chain is the sorted one, and its length is known.
    const r = rng(8)
    const x = Array.from({ length: 24 }, () => r())
    const cost = (a: number, b: number) => Math.abs(x[a] - x[b])
    expect(total(bestOrder(24, cost), cost)).toBeLessThan(1.02 * (Math.max(...x) - Math.min(...x)))
  })
})

describe('tempo relations', () => {
  it('counts half and double time as the same dance', () => {
    expect(tempoSteps(85, 170)).toEqual([1, 2])
    expect(tempoSteps(170, 86)).toEqual([2, 1])
    expect(tempoSteps(96, 100)).toEqual([1, 1])
    expect(tempoGap(75, 150)).toBeCloseTo(0, 6)
    expect(tempoGap(100, 104)).toBeCloseTo(Math.log(1.04), 6)
  })
})
