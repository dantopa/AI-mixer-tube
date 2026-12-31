import { describe, expect, it } from 'vitest'
import { Limiter } from '../src/core/engine/limiter.ts'
import { rng, SR } from './fixtures/band.ts'

const HOP = 512

function run(x: Float32Array): Float32Array {
  const limiter = new Limiter()
  const out = x.slice()
  for (let i = 0; i + HOP <= out.length; i += HOP) limiter.process(out.subarray(i, i + HOP), out.slice(i, i + HOP))
  return out
}

describe('the limiter', () => {
  it('lets go after a peak, whatever its height', () => {
    const r = rng(5)
    for (let n = 0; n < 60; n++) {
      const x = Float32Array.from({ length: SR }, (_, i) => 0.3 * Math.sin(i * 0.05))
      const peak = 1 + 2 * r()
      x[3000] = peak
      const y = run(x)
      let top = 0
      for (const v of y) top = Math.max(top, Math.abs(v))
      expect(top).toBeLessThanOrEqual(0.9701)
      // A second later it is as if nothing had happened.
      for (let i = y.length - HOP * 3; i < y.length - HOP * 2; i++)
        expect(Math.abs(y[i] - x[i - Limiter.latency]), `peak ${peak}`).toBeLessThan(2e-3)
    }
  })

  it('does not touch what stays under the ceiling', () => {
    const x = Float32Array.from({ length: 20_000 }, (_, i) => 0.95 * Math.sin(i * 0.031))
    const y = run(x)
    for (let i = Limiter.latency; i < 19_000; i++) if (y[i] !== x[i - Limiter.latency]) throw new Error(`changed at ${i}`)
  })
})
