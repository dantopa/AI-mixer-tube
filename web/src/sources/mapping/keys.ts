import type { MusicalKey } from '../contract.ts'

const NOTES: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }

/** Keys the way files and sites write them: "A minor", "G flat major", "F#m", "Bbmin", "8A" (Camelot), "1m" (Open Key). */
export function parseKey(text: string): MusicalKey | undefined {
  const t = text.trim().toLowerCase().replace(/♭/g, 'b').replace(/♯/g, '#')
  const wheel = /^(1[0-2]|0?[1-9])\s*([abdm])$/.exec(t)
  if (wheel) {
    // Both wheels go round in fifths. Camelot puts C major at 8B and A minor at 8A; Open Key at 1d and 1m.
    const camelot = wheel[2] === 'a' || wheel[2] === 'b'
    const fifths = Number(wheel[1]) - (camelot ? 8 : 1)
    const minor = wheel[2] === 'a' || wheel[2] === 'm'
    return { tonic: mod12(fifths * 7 + (minor ? 9 : 0)), mode: minor ? 'minor' : 'major' }
  }
  const named = /^([a-g])\s*(#|b|sharp|flat)?\s*(m|min|minor|maj|major)?$/.exec(t)
  if (!named) return undefined
  const [, note, accidental, mode] = named
  const shift = accidental === '#' || accidental === 'sharp' ? 1 : accidental ? -1 : 0
  return { tonic: mod12(NOTES[note] + shift), mode: mode?.startsWith('m') && !mode.startsWith('maj') ? 'minor' : 'major' }
}

const mod12 = (n: number) => ((n % 12) + 12) % 12
