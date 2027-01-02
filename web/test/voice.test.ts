import { describe, expect, it } from 'vitest'
import { findVoice, spansOf, sungBetween, VOICE_BINS, VOICE_FRAMES, VOICE_RATE } from '../src/core/analysis/voice.ts'
import { MEL_RATE } from '../src/core/analysis/mel.ts'

/** Columns of a minute in which the voice has [level] of everything between each pair of seconds, and next to nothing outside. */
function minute(...spans: [from: number, to: number, level: number][]) {
  const all = new Float32Array(Math.round(60 * VOICE_RATE)).fill(100)
  const sung = all.map((_, i) => 100 * (spans.find(([from, to]) => i / VOICE_RATE >= from && i / VOICE_RATE < to)?.[2] ?? 0.005))
  return spansOf(sung, all)
}

describe('the voice', () => {
  it('is where it is a good part of what sounds: a breath does not break it, and a shout is not singing', () => {
    const found = minute([10, 20, 0.4], [20.8, 30, 0.3], [40, 40.2, 0.3], [50, 55, 0.5])
    expect(found.length).toBe(4)
    for (const [i, t] of [10, 30, 50, 55].entries()) expect(Math.abs(found[i] - t)).toBeLessThan(0.3)
    expect(sungBetween(found, 0, 9)).toBe(0)
    expect(sungBetween(found, 12, 28)).toBe(1)
    expect(sungBetween(found, 52, 58)).toBeCloseTo(0.5, 1)
  })

  it('is not found in silence, nor in music without one', () => {
    expect(spansOf(new Float32Array(900), new Float32Array(900)).length).toBe(0)
    expect(minute().length).toBe(0)
  })

  it('shows the network the picture it was made with, in time', async () => {
    // A full-scale tone from second 5 on: half of it in its bin of a 4096-point Hann frame at 44.1 kHz is 1024.
    const hz = (100 * 44_100) / 4096
    const mono = Float32Array.from({ length: 14 * MEL_RATE }, (_, i) =>
      i < 5 * MEL_RATE ? 0 : Math.sin((2 * Math.PI * hz * i) / MEL_RATE),
    )
    const pictures: Float32Array[] = []
    const found = await findVoice(async (p) => {
      pictures.push(p.slice())
      return p.map((x) => 0.6 * x)
    }, mono)
    expect(pictures).toHaveLength(2)
    const column = Math.round(8 * VOICE_RATE)
    expect(column).toBeLessThan(VOICE_FRAMES)
    expect(pictures[0][column * VOICE_BINS + 100]).toBeCloseTo(1024, -1)
    expect(pictures[0][column * VOICE_BINS + 300]).toBeLessThan(1)
    expect(found.length).toBe(2)
    expect(Math.abs(found[0] - 5)).toBeLessThan(0.3)
  })
})
