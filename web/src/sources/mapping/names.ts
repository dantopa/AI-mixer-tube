/** Lower case, no accents, only letters and digits of any script, single spaces. "÷" and the like survive as they are. */
export function plain(text: string): string {
  const folded = text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/['’`´]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
  return folded || text.trim().toLowerCase()
}

/** Words that say nothing about who is playing: "Los Palmeras" and "Los Mirlos" share only one of these. */
const FILLER = new Set([
  'los',
  'las',
  'la',
  'el',
  'lo',
  'the',
  'a',
  'dj',
  'mc',
  'grupo',
  'banda',
  'orquesta',
  'y',
  'and',
  'e',
  'de',
  'del',
  'con',
  'with',
  'x',
  'vs',
  'feat',
  'ft',
  'featuring',
  'su',
  'sus',
  'his',
  'her',
  'official',
  'oficial',
  'topic',
  'vevo',
])

export function artistWords(names: string[]): Set<string> {
  const words = names.flatMap((n) => plain(n).split(' '))
  const telling = words.filter((w) => !FILLER.has(w))
  return new Set(telling.length ? telling : words)
}

/**
 * How much two lists of artists agree, 0..1: the share of the shorter one that is in the longer one. Sources disagree on
 * whom to credit ("Damas Gratis" / "Damas Gratis, Viru Kumbieron"), so the guests of one side do not count against it.
 */
export const artistsAgree = (a: string[], b: string[]): number => wordsAgree(artistWords(a), artistWords(b))

export function wordsAgree(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const w of a) if (b.has(w)) shared++
  return shared / Math.min(a.size, b.size)
}

/** 1 = the same letters; below, how few edits apart they are. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1
  const n = Math.max(a.length, b.length)
  return n === 0 ? 1 : 1 - editDistance(a, b) / n
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    previous = current
  }
  return previous[b.length]
}
