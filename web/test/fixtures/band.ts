/**
 * A tiny synthetic band. Every event is written at an exact time, so a rendered song comes with its true beats, bars and
 * phrases: that is what the tests measure the analysis and the mixing against.
 */
export const SR = 44_100

export interface Song {
  left: Float32Array
  right: Float32Array
  bpm: number
  beats: number[]
  /** Indices into `beats` of every bar's 1. */
  bars: number[]
  /** Seconds where each section starts (all multiples of 8 bars). */
  sections: { start: number; name: SectionName }[]
}

export type SectionName = 'intro' | 'verse' | 'chorus' | 'break' | 'outro'

export interface SongSpec {
  bpm: number
  style?: 'cumbia' | 'house'
  /** Semitones above A. */
  root?: number
  minor?: boolean
  arrangement?: [SectionName, number][]
  seed?: number
  /** Silence (seconds) before the first beat. */
  lead?: number
  /** Beat time offsets (seconds) for a band that breathes; receives the beat index. */
  drift?: (beat: number) => number
  gain?: number
}

export const rng = (seed: number) => {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 4294967296
  }
}

const DEFAULT_ARRANGEMENT: [SectionName, number][] = [
  ['intro', 8],
  ['verse', 16],
  ['chorus', 16],
  ['break', 8],
  ['chorus', 16],
  ['outro', 8],
]

export function playSong(spec: SongSpec): Song {
  const { bpm, style = 'cumbia', root = 0, minor = true, arrangement = DEFAULT_ARRANGEMENT, seed = 1, lead = 0.25 } = spec
  const drift = spec.drift ?? (() => 0)
  const gain = spec.gain ?? 0.5
  const beat = 60 / bpm
  const totalBars = arrangement.reduce((n, [, bars]) => n + bars, 0)
  const totalBeats = totalBars * 4
  const at = (b: number) => {
    const i = Math.floor(b)
    const t0 = lead + i * beat + drift(i)
    const t1 = lead + (i + 1) * beat + drift(i + 1)
    return t0 + (t1 - t0) * (b - i)
  }
  const n = Math.ceil((at(totalBeats) + 1.5) * SR)
  const left = new Float32Array(n)
  const right = new Float32Array(n)
  const r = rng(seed)
  // Every distinct sound is computed once and then stamped wherever it is played.
  const sounds = new Map<string, Float32Array>()
  const add = (time: number, name: string, dur: number, pan: number, level: number, f: (t: number) => number) => {
    let sound = sounds.get(name)
    if (!sound) sounds.set(name, (sound = Float32Array.from({ length: Math.ceil(dur * SR) }, (_, i) => f(i / SR))))
    const s0 = Math.round(time * SR)
    const gl = level * gain * Math.cos(((pan + 1) * Math.PI) / 4) * Math.SQRT2
    const gr = level * gain * Math.sin(((pan + 1) * Math.PI) / 4) * Math.SQRT2
    for (let i = Math.max(0, -s0); i < sound.length && s0 + i < n; i++) {
      left[s0 + i] += sound[i] * gl
      right[s0 + i] += sound[i] * gr
    }
  }
  const kick = (t: number, a = 0.8) =>
    add(
      t,
      'kick',
      0.3,
      0,
      a,
      (x) => Math.sin(2 * Math.PI * (48 * x + (90 / 38) * (1 - Math.exp(-38 * x)))) * Math.exp(-11 * x) * Math.min(1, x * 1500),
    )
  const noiseHit = (t: number, a: number, decay: number, pan: number, bright: boolean) => {
    // Four takes of each hit: real ones are never twice the same.
    const take = Math.floor(r() * 4)
    let p = 0
    add(t, `noise ${decay} ${bright} ${take}`, 5 / decay, pan, a, (x) => {
      const w = r() * 2 - 1
      const y = bright ? w - p : w
      p = w
      return y * Math.exp(-decay * x) * Math.min(1, x * 2000)
    })
  }
  const freq = (semi: number) => 110 * 2 ** ((root + semi) / 12)
  const bass = (t: number, dur: number, semi: number) => {
    const f = freq(semi) / 2
    add(t, `bass ${semi} ${dur}`, dur, 0, 0.42, (x) => {
      const env = Math.min(1, x * 200) * Math.exp(-2.5 * x) * Math.min(1, (dur - x) * 100)
      const p = 2 * Math.PI * f * x
      return env * (Math.sin(p) + 0.35 * Math.sin(2 * p) + 0.15 * Math.sin(3 * p))
    })
  }
  const keys = (t: number, dur: number, semis: number[], a: number) => {
    for (const s of semis) {
      const f = freq(s) * 2
      add(t, `keys ${s} ${dur}`, dur, 0.4, a / semis.length, (x) => {
        const env = Math.min(1, x * 120) * Math.min(1, (dur - x) * 60) * Math.exp(-1.2 * x)
        const p = 2 * Math.PI * f * x
        return env * (Math.sin(p) + 0.5 * Math.sin(2 * p) + 0.33 * Math.sin(3 * p) + 0.2 * Math.sin(4 * p))
      })
    }
  }
  const voice = (t: number, dur: number, semi: number, a: number) => {
    const f = freq(semi) * 4
    add(t, `voice ${semi} ${dur}`, dur, -0.2, a, (x) => {
      const env = Math.min(1, x * 30) * Math.min(1, (dur - x) * 25)
      const p = 2 * Math.PI * (f * x + 0.35 * Math.sin(2 * Math.PI * 5.5 * x))
      return env * (Math.sin(p) + 0.6 * Math.sin(2 * p) + 0.35 * Math.sin(3 * p) + 0.2 * Math.sin(5 * p))
    })
  }

  const third = minor ? 3 : 4
  // i - VI - III - VII (or I - V - vi - IV): one chord per bar, repeating every four.
  const roots = minor ? [0, 8, 3, 10] : [0, 7, 9, 5]
  const chord = (bar: number) => {
    const c = roots[bar % 4]
    const isMinor = minor ? c === 0 : c === 9
    return [c, c + (isMinor ? 3 : 4), c + 7].map((s) => (s >= 12 ? s - 12 : s))
  }
  const scale = [0, 2, third, 5, 7, minor ? 8 : 9, minor ? 10 : 11]
  const melodies = new Map<SectionName, number[]>()
  const melody = (name: SectionName) => {
    let m = melodies.get(name)
    if (!m) melodies.set(name, (m = Array.from({ length: 16 }, () => scale[Math.floor(r() * scale.length)])))
    return m
  }

  const beats: number[] = []
  const bars: number[] = []
  const sections: Song['sections'] = []
  let bar = 0
  for (const [name, length] of arrangement) {
    sections.push({ start: at(bar * 4), name })
    const drums = name !== 'break'
    const hasBass = name !== 'intro' && name !== 'break'
    const hasKeys = name !== 'intro' && name !== 'outro'
    const hasVoice = name === 'verse' || name === 'chorus'
    for (let k = 0; k < length; k++, bar++) {
      const b0 = bar * 4
      bars.push(beats.length)
      for (let b = 0; b < 4; b++) beats.push(at(b0 + b))
      const fill = k === length - 1
      const c = chord(bar)
      if (k === 0) noiseHit(at(b0), 0.5, 2.2, 0.1, true)
      if (drums) {
        for (let b = 0; b < 4; b++) {
          if (style === 'house') {
            if (!fill || b < 2) kick(at(b0 + b))
            noiseHit(at(b0 + b + 0.5), 0.22, 45, 0.3, true)
            if (b % 2 === 1) noiseHit(at(b0 + b), 0.35, 22, -0.1, false)
          } else {
            // Cumbia: kick on every beat, the guiro's "chi-qui-chi" on beat, 1/2 and 3/4, the timbal on 2 and 4.
            if (!fill || b < 3) kick(at(b0 + b), b % 2 === 0 ? 0.8 : 0.6)
            noiseHit(at(b0 + b), 0.16, 25, 0.35, true)
            noiseHit(at(b0 + b + 0.5), 0.13, 60, 0.35, true)
            noiseHit(at(b0 + b + 0.75), 0.13, 60, 0.35, true)
            if (b % 2 === 1) noiseHit(at(b0 + b), 0.28, 28, -0.3, false)
          }
        }
      }
      if (hasBass) {
        const line: [number, number, number][] =
          style === 'house'
            ? [
                [0.5, 0.4, 0],
                [1.5, 0.4, 0],
                [2.5, 0.4, 2],
                [3.5, 0.4, 0],
              ]
            : [
                [0, 0.9, 0],
                [1.5, 0.45, 2],
                [2, 0.9, 2],
                [3.5, 0.45, 0],
              ]
        for (const [p, d, deg] of line) bass(at(b0 + p), d * beat, c[deg])
      }
      if (hasKeys) for (let b = 0; b < 4; b++) keys(at(b0 + b + 0.5), 0.35 * beat, c, name === 'chorus' ? 0.4 : 0.26)
      else if (name === 'outro' && k < length / 2) keys(at(b0), 3.5 * beat, c, 0.2)
      if (name === 'break') keys(at(b0), 3.9 * beat, c, 0.35)
      if (hasVoice) {
        const m = melody(name)
        for (let q = 0; q < 4; q++) voice(at(b0 + q), 0.85 * beat, m[(k % 4) * 4 + q], name === 'chorus' ? 0.16 : 0.11)
      }
    }
  }
  return { left, right, bpm, beats, bars, sections }
}

/** 16-bit stereo WAV, for the browser tests and for listening. */
export function wav(left: Float32Array, right: Float32Array, sampleRate = SR): Uint8Array<ArrayBuffer> {
  const n = left.length
  const out = new Uint8Array(44 + n * 4)
  const v = new DataView(out.buffer)
  const text = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  text(0, 'RIFF')
  v.setUint32(4, 36 + n * 4, true)
  text(8, 'WAVEfmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 2, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * 4, true)
  v.setUint16(32, 4, true)
  v.setUint16(34, 16, true)
  text(36, 'data')
  v.setUint32(40, n * 4, true)
  for (let i = 0; i < n; i++) {
    v.setInt16(44 + i * 4, Math.max(-32768, Math.min(32767, Math.round(left[i] * 32767))), true)
    v.setInt16(46 + i * 4, Math.max(-32768, Math.min(32767, Math.round(right[i] * 32767))), true)
  }
  return out
}
