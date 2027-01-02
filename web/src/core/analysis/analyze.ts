import { SAMPLE_RATE, type Pcm } from '../audio.ts'
import { halfRateMono } from '../dsp/decimate.ts'
import { describeBars, type Bars } from './bars.ts'
import { trackBeats, type BeatNet } from './beatNet.ts'
import { decodeGrid } from './grid.ts'
import { bandLevels, LEVEL_RATE, loudness, type Levels } from './levels.ts'
import { logMel, MEL_BANDS } from './mel.ts'
import { findPhrases, type Phrases } from './phrases.ts'
import { hitCurve, median, percentile, refineGrid, type Grid } from './refine.ts'
import { chroma, findKey, type Key } from './tonality.ts'
import { findVoice, type Voice, type VoiceNet } from './voice.ts'

/** Bump when a change makes stored analyses worth recomputing. */
export const ANALYSIS_VERSION = 2

/** Everything the DJ knows about a song. Plain data: it is stored as is and crosses threads as is. */
export interface Analysis {
  version: number
  /** Only enough to play the song alone (its length and level): the rest is still being worked out. */
  sketch?: true
  /** It has been heard whole and there is no pulse in it: it plays to its end, and the next song starts clean. */
  beatless?: true
  /** Seconds. */
  duration: number
  /** Integrated loudness, LUFS. */
  loudness: number
  /** Largest sample, linear. */
  peak: number
  grid: Grid
  bars: Bars
  phrases: Phrases
  key: Key | null
  /** Who sings when; null when it could not be found out. */
  voice: Voice | null
  /** Strength of the audible hits, [LEVEL_RATE] columns per second. */
  hits: Uint8Array<ArrayBuffer>
  /** For drawing: bass, middle and top levels, interleaved, [WAVE_RATE] columns per second, 0..255. */
  wave: Uint8Array<ArrayBuffer>
}

export const WAVE_RATE = LEVEL_RATE / 2

/** Frames per network run. Half of what it was trained on: twice as fast, and measured equal on the corpus. */
const CHUNK = 750

export type AnalysisStep = 'listening' | 'beats' | 'voice' | 'structure'

export class NoBeatError extends Error {
  constructor() {
    super('No steady beat was found in this recording')
    this.name = 'NoBeatError'
  }
}

/** What a song can start playing with, in a fraction of a second. */
export function sketch(pcm: Pcm): Analysis {
  const duration = pcm.left.length / SAMPLE_RATE
  const loud = loudness(pcm)
  const beats = Float64Array.from({ length: Math.max(2, Math.floor(duration * 2)) }, (_, i) => i / 2)
  return {
    version: ANALYSIS_VERSION,
    sketch: true,
    duration,
    loudness: loud.integrated,
    peak: loud.peak,
    grid: {
      beats,
      position: beats.reduce((p, _, i) => ((p[i] = i % 4), p), new Uint8Array(beats.length)),
      beatsPerBar: 4,
      bpm: 120,
      steadiness: 0,
    },
    bars: {
      count: 0,
      start: new Float64Array(1),
      beat: new Int32Array(1),
      low: new Float32Array(0),
      mid: new Float32Array(0),
      high: new Float32Array(0),
      lowStep: new Float32Array(0),
      highStep: new Float32Array(0),
      chroma: new Float32Array(0),
      timbre: new Float32Array(0),
    },
    phrases: { position: new Uint8Array(0), change: new Float32Array(0), certainty: 0, blockCertainty: 0 },
    key: null,
    voice: null,
    hits: new Uint8Array(0),
    wave: new Uint8Array(0),
  }
}

/** Whether there are beats to count in it: a sketch only pretends to have them. */
export const hasPulse = (a: Analysis) => !a.sketch && !a.beatless

/** For a song that is already playing when it turns out that nothing can be hooked on it. */
export function beatless({ sketch: _, ...known }: Analysis): Analysis {
  return { ...known, beatless: true }
}

/** News while a song is being analysed. */
export interface AnalysisWatcher {
  progress?(step: AnalysisStep, share: number): void
  /** The drawing of the song, long before the rest is known. */
  wave?(wave: Uint8Array<ArrayBuffer>): void
  /** The samples are not looked at any more: what takes longest is still to come, and works from what has been written down. */
  samplesDone?(): void
  /** Its tempo and key, more or less, long before the rest: enough to know that it is not worth going on. */
  glimpse?(glimpse: Glimpse): void
}

export interface Glimpse {
  bpm: number
  key: Key | null
}

/** Chunks of the middle of a song looked at for a glimpse of it: half a minute. */
const GLIMPSE = 2

export interface Nets {
  beats: BeatNet
  voice: VoiceNet
}

export async function analyze(pcm: Pcm, nets: Nets, watcher: AnalysisWatcher = {}): Promise<Analysis> {
  const onProgress = watcher.progress?.bind(watcher)
  const duration = pcm.left.length / SAMPLE_RATE
  onProgress?.('listening', 0)
  const levels = bandLevels(pcm)
  const wave = drawable(levels)
  watcher.wave?.(wave)
  onProgress?.('listening', 0.2)
  const mono = halfRateMono(pcm.left, pcm.right)
  const mel = logMel(mono)
  onProgress?.('listening', 0.5)
  const loud = loudness(pcm)
  const notes = chroma(mono)
  watcher.samplesDone?.()
  onProgress?.('beats', 0)
  if (watcher.glimpse && mel.frames > 4 * GLIMPSE * CHUNK) {
    const from = Math.floor(mel.frames * 0.45) - CHUNK
    const middle = { frames: GLIMPSE * CHUNK, data: mel.data.subarray(from * MEL_BANDS, (from + GLIMPSE * CHUNK) * MEL_BANDS) }
    const seen = decodeGrid(await trackBeats(nets.beats, middle, CHUNK))
    if (seen && seen.beats.length > 16) {
      const gaps = Array.from(seen.beats.subarray(1), (t, i) => t - seen.beats[i])
      watcher.glimpse({ bpm: 60 / median(gaps), key: findKey(notes) })
    }
  }
  const logits = await trackBeats(nets.beats, mel, CHUNK, (share) => onProgress?.('beats', share))
  const raw = decodeGrid(logits)
  if (!raw || raw.beats.length < 32) throw new NoBeatError()
  onProgress?.('voice', 0)
  const voice = await findVoice(nets.voice, mono, (share) => onProgress?.('voice', share))
  onProgress?.('structure', 0)
  const grid = refineGrid(raw, levels, duration)
  const bars = describeBars(grid, levels, notes, mel)
  return {
    version: ANALYSIS_VERSION,
    duration,
    loudness: loud.integrated,
    peak: loud.peak,
    grid,
    bars,
    phrases: findPhrases(bars),
    key: findKey(notes),
    voice,
    hits: hitCurve(levels),
    wave,
  }
}

/** Each band against its own loud level, on a square-root scale: quiet parts stay visible, the bass does not hide the rest. */
function drawable(levels: Levels): Uint8Array<ArrayBuffer> {
  const n = levels.low.length >> 1
  const out = new Uint8Array(n * 3)
  const ref = Math.max(percentile(levels.low, 0.98), percentile(levels.mid, 0.98), 1e-4)
  const top = Math.max(percentile(levels.high, 0.98), 0.12 * ref)
  for (const [band, x, scale] of [
    [0, levels.low, ref],
    [1, levels.mid, ref],
    [2, levels.high, top],
  ] as const) {
    for (let i = 0; i < n; i++) out[i * 3 + band] = Math.min(255, Math.round(255 * Math.sqrt(Math.max(x[2 * i], x[2 * i + 1]) / scale)))
  }
  return out
}
