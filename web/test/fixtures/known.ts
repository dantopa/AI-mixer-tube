import { ANALYSIS_VERSION, type Analysis } from '../../src/core/analysis/analyze.ts'
import { describeBars } from '../../src/core/analysis/bars.ts'
import { bandLevels, loudness } from '../../src/core/analysis/levels.ts'
import { logMel } from '../../src/core/analysis/mel.ts'
import { findPhrases } from '../../src/core/analysis/phrases.ts'
import { hitCurve, type Grid } from '../../src/core/analysis/refine.ts'
import { chroma, findKey } from '../../src/core/analysis/tonality.ts'
import { SAMPLE_RATE } from '../../src/core/audio.ts'
import { halfRateMono } from '../../src/core/dsp/decimate.ts'
import type { ReadSource } from '../../src/core/engine/vocoder.ts'
import type { Song } from './band.ts'

/** The analysis of a synthetic song with its true beats in place of the network's: tests of everything after it. */
export function analysisOf(song: Song): Analysis {
  const duration = song.left.length / SAMPLE_RATE
  const position = new Uint8Array(song.beats.length)
  for (let i = 0; i < position.length; i++) position[i] = i % 4
  const grid: Grid = { beats: Float64Array.from(song.beats), position, beatsPerBar: 4, bpm: song.bpm, steadiness: 1 }
  const mono = halfRateMono(song.left, song.right)
  const notes = chroma(mono)
  const levels = bandLevels(song)
  const bars = describeBars(grid, levels, notes, logMel(mono))
  const loud = loudness(song)
  return { version: ANALYSIS_VERSION, duration, loudness: loud.integrated, peak: loud.peak, grid, bars, phrases: findPhrases(bars), key: findKey(notes), hits: hitCurve(levels), wave: new Uint8Array(0) }
}

export const reader = (song: { left: Float32Array; right: Float32Array }): ReadSource => (start, count, left, right) => {
  for (let i = 0; i < count; i++) {
    left[i] = song.left[start + i] ?? 0
    right[i] = song.right[start + i] ?? 0
  }
}
