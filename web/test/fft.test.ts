import { describe, expect, it } from 'vitest'
import { FFT } from '../src/core/dsp/fft.ts'

const noise = (n: number, seed = 1) => {
  let s = seed
  return Float32Array.from({ length: n }, () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    return s / 0x3fffffff - 1
  })
}

describe('FFT', () => {
  for (const n of [4, 8, 16, 128, 2048]) {
    it(`matches the direct DFT for n=${n}`, () => {
      const re = noise(n, 3)
      const im = noise(n, 7)
      const xr = re.slice()
      const xi = im.slice()
      new FFT(n).forward(re, im)
      const step = Math.max(1, n >> 5)
      for (let k = 0; k < n; k += step) {
        let sr = 0
        let si = 0
        for (let t = 0; t < n; t++) {
          const a = (-2 * Math.PI * ((k * t) % n)) / n
          sr += xr[t] * Math.cos(a) - xi[t] * Math.sin(a)
          si += xr[t] * Math.sin(a) + xi[t] * Math.cos(a)
        }
        expect(Math.abs(re[k] - sr)).toBeLessThan(1e-3)
        expect(Math.abs(im[k] - si)).toBeLessThan(1e-3)
      }
    })

    it(`inverts itself for n=${n}`, () => {
      const re = noise(n, 5)
      const im = noise(n, 9)
      const r0 = re.slice()
      const i0 = im.slice()
      const fft = new FFT(n)
      fft.forward(re, im)
      fft.inverse(re, im)
      for (let i = 0; i < n; i++) {
        expect(Math.abs(re[i] - r0[i])).toBeLessThan(1e-5)
        expect(Math.abs(im[i] - i0[i])).toBeLessThan(1e-5)
      }
    })
  }
})
