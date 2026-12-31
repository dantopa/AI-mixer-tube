import { WAVE_RATE, type Analysis } from '../../core/analysis/analyze.ts'
import { SAMPLE_RATE } from '../../core/audio.ts'
import type { Clip } from '../../core/engine/timeline.ts'
import { beatAt, beatTime } from '../../core/mix/set.ts'

/** Teeth per beat a song is cut into. They stand on its own beats, so in a mix those of the two songs mesh like a zip. */
export const PER_BEAT = 8

/** Heights (0..255) of the bass, middle and top of every tooth of a song, as recorded. */
function carve(a: Analysis, wave: Uint8Array): Uint8Array {
  const count = (a.grid.beats.length - 1) * PER_BEAT
  const out = new Uint8Array(count * 3)
  for (let j = 0; j < count; j++) {
    const from = Math.max(0, Math.round(beatTime(a, j / PER_BEAT) * WAVE_RATE))
    const to = Math.max(from + 1, Math.round(beatTime(a, (j + 1) / PER_BEAT) * WAVE_RATE))
    for (let i = from * 3; i < Math.min(wave.length, to * 3); i += 3) {
      for (let b = 0; b < 3; b++) if (wave[i + b] > out[j * 3 + b]) out[j * 3 + b] = wave[i + b]
    }
  }
  return out
}

const carved = new WeakMap<Uint8Array, { of: Analysis; teeth: Uint8Array }>()

export function teethOf(a: Analysis, wave: Uint8Array): Uint8Array {
  let known = carved.get(wave)
  if (known?.of !== a) carved.set(wave, (known = { of: a, teeth: carve(a, wave) }))
  return known.teeth
}

/**
 * Calls [tooth] for every tooth of a clip between two set frames, left to right: its set frame, how many frames it lasts,
 * and which one it is in the song. [every] = 2 joins them in pairs, for small screens.
 */
export function eachTooth(
  clip: Clip,
  a: Analysis,
  from: number,
  to: number,
  every: number,
  tooth: (at: number, length: number, index: number) => void,
): void {
  for (const seg of clip.segments) {
    if (seg.at + seg.length <= from) continue
    if (seg.at >= to) break
    const speed = seg.span / seg.length
    const first = seg.from + Math.max(0, from - seg.at) * speed
    const last = seg.from + Math.min(seg.length, to - seg.at) * speed
    // A tooth belongs to the stretch its left edge is in: the seams between stretches show neither gaps nor doubles.
    for (let j = Math.ceil((beatAt(a, first / SAMPLE_RATE) * PER_BEAT) / every - 1e-3) * every; ; j += every) {
      const start = beatTime(a, j / PER_BEAT) * SAMPLE_RATE
      // Written so that a number gone wrong ends the loop too.
      if (!(start < last - 1)) break
      const end = beatTime(a, (j + every) / PER_BEAT) * SAMPLE_RATE
      tooth(seg.at + (start - seg.from) / speed, (end - start) / speed, j)
    }
  }
}
