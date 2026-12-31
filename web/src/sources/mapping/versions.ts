import { plain } from './names.ts'

/**
 * Which recording of a song a title is talking about.
 *
 * To a listener a song and its remix are "the same song"; to a DJ they are two records with another tempo, another
 * structure and another length. So the title is split into the song and everything that says "not the original", and two
 * titles are the same recording only when both halves agree. When one side names a remix and the other does not, that is
 * not a small difference to average away: it is a no.
 */
export type VersionTrait =
  | 'remix'
  | 'live'
  | 'radio-edit'
  | 'extended'
  | 'instrumental'
  | 'acapella'
  | 'acoustic'
  /** Slowed, sped up, "rebajada". */
  | 'tempo'
  | 'demo'
  | 'cover'

export interface Version {
  /** Sorted, no repeats. Empty = the original recording. */
  traits: VersionTrait[]
  /** What tells this remix (or concert, or cover) from another one: "raztha cumbia", "luna park 1997". May be empty. */
  by: string
  /** As it was written, to show it. */
  label: string
}

export interface ParsedTitle {
  /** The song's name alone, as written. */
  song: string
  version: Version
  /** Artists credited inside the title: "(feat. Viru Kumbieron)". */
  guests: string[]
}

export const ORIGINAL: Version = { traits: [], by: '', label: '' }

/** Says nothing about the recording: what the video shows, how it was sold. A remaster is the same performance. */
const NOISE =
  /^(the )?((official|oficial) )?((music|lyrics?|lyric) )?(video ?(clip)?( oficial| official)?|audio( oficial| official)?|visuali[sz]er|lyrics?|letra|con letra|hd|hq|4k|full hd|official|oficial|explicit|bonus( track)?|mono|stereo|free( download| dl)?|out now|premiere|estreno|(digital )?(\d{4} )?(digital )?remaster(ed|izad[oa])?( \d{4})?( version)?|(prod|produced|producido) (by |por )?.+|original( mix| version)?|version original|album (version|mix)|main (mix|version)|clip)$/

const GUESTS = /^(?:feat|ft|featuring|with|con|junto a)\b\.?\s*(.+)$/i

const TRAITS: [VersionTrait, RegExp][] = [
  ['live', /\b(live|en vivo|en directo|ao vivo|vivo en|concierto|concert|recital|unplugged|live session)\b/],
  [
    'radio-edit',
    /\b(radio (edit|version|mix|cut)|(edit|version|mix) radio|single (edit|version|mix)|short (version|edit|mix)|version corta)\b/,
  ],
  [
    'extended',
    /\b(extended|extendida|extendido|club (mix|version|edit)|12 ?(inch|mix|version)|long version|version larga|full length|dj (edit|tool|friendly|version)|intro (edit|version|clean|dirty|outro))\b/,
  ],
  ['instrumental', /\b(instrumental|karaoke|pista)\b/],
  ['acapella', /\b(a ?cap+ella|vocals? only|solo voz|voz sola)\b/],
  ['acoustic', /\b(acoustic|acustic[oa]|unplugged|piano version|stripped)\b/],
  ['tempo', /\b(slowed|slow(ed)? (and|n) reverb|sped up|speed up|nightcore|rebajad[oa]s?|acelerad[oa]|chopped( and screwed)?|screwed)\b/],
  ['demo', /\b(demo|maqueta|rehearsal|ensayo)\b/],
  ['cover', /\b(cover|tributo|tribute)\b/],
]

/** The words that make something somebody's own cut of the song. Looked for once the longer names above are out. */
const REMIX =
  /\b(remix(ed|es)?|rmx|re ?work(ed)?|re ?edit|re ?fix|re ?make|boot ?leg|flip|v ?i ?p|mash ?up|dub|re ?visited|megamix|enganchado|edit|mix|version|refix|cut)\b/

/** Left over in a version's name without telling it from another. */
const EMPTY_WORDS = new Set([
  'the',
  'official',
  'oficial',
  'original',
  'version',
  'mix',
  'edit',
  'full',
  'by',
  'at',
  'in',
  'from',
  'on',
  'en',
  'el',
  'la',
  'de',
  'del',
  'desde',
  'by',
  'por',
  'free',
  'download',
  'and',
  'y',
  'a',
  'reverb',
])

export function parseTitle(title: string, disambiguation?: string): ParsedTitle {
  const guests: string[] = []
  const said: string[] = []
  let song = title

  const consider = (segment: string): 'keep' | 'drop' => {
    const text = segment.trim()
    const flat = plain(text)
    if (!flat || NOISE.test(flat)) return 'drop'
    const guest = GUESTS.exec(text)
    if (guest) {
      guests.push(...splitNames(guest[1]))
      return 'drop'
    }
    if (!traitsOf(flat).length) return 'keep'
    said.push(text)
    return 'drop'
  }

  song = song.replace(/\s*[([{]([^()[\]{}]*)[)\]}]/g, (whole, inside: string) => (consider(inside) === 'drop' ? '' : whole))
  // "Song - Radio Edit", "Song | En vivo en Luna Park": only a tail that is a version leaves; "A - B" stays whole.
  for (;;) {
    const cut = /^(.+?)\s+[-–—|]\s+([^–—|]+?)$/.exec(song)
    if (!cut || consider(cut[2]) === 'keep') break
    song = cut[1]
  }
  // "La bestia pop en vivo", "Tema x feat. y" without any punctuation.
  song = song.replace(/\s+(en vivo|en directo|ao vivo)$/i, (_, words: string) => (said.push(words), ''))
  // "GIPSY WOMAN CUMBIA REMIX !": whose it is cannot be told from the song's own words, but it is not the original.
  song = song.replace(/\s+(remix|rmx|boot ?leg|flip|mash[- ]?up|re-?work|re-?edit)\W*$/i, (_, word: string) => (said.push(word), ''))
  song = song.replace(/\s+(?:feat|ft|featuring)\.?\s+(.+)$/i, (_, who: string) => (guests.push(...splitNames(who)), ''))
  if (disambiguation && addsSomething(disambiguation, said)) consider(disambiguation)

  song = song.replace(/\s+/g, ' ').trim() || title.trim()
  return { song, version: versionOf(said), guests }
}

/** A side note that only repeats what the title says ("Raztha Remix", and beside it "remix") is not worth writing twice. */
function addsSomething(note: string, said: string[]): boolean {
  const known = said.flatMap((s) => traitsOf(plain(s)))
  return nameLeft(plain(note)) !== '' || traitsOf(plain(note)).some((t) => !known.includes(t))
}

function traitsOf(flat: string): VersionTrait[] {
  const found: VersionTrait[] = []
  let rest = flat
  for (const [trait, words] of TRAITS) {
    if (!words.test(rest)) continue
    found.push(trait)
    rest = rest.replace(new RegExp(words, 'g'), ' ')
  }
  // "Extended Mix" is an extended, not a remix by nobody; "Tiësto Extended Remix" is both.
  const cut = REMIX.exec(rest)
  if (cut && (!/^(edit|mix|version|cut)$/.test(cut[0]) || !found.length || nameLeft(rest))) found.push('remix')
  return found
}

function nameLeft(flat: string): string {
  let rest = flat
  for (const [, words] of TRAITS) rest = rest.replace(new RegExp(words, 'g'), ' ')
  return rest
    .replace(new RegExp(REMIX, 'g'), ' ')
    .split(' ')
    .filter((w) => w && !EMPTY_WORDS.has(w))
    .join(' ')
}

function versionOf(said: string[]): Version {
  if (said.length === 0) return ORIGINAL
  const flat = said.map(plain)
  const traits = [...new Set(flat.flatMap(traitsOf))].sort()
  const by = [...new Set(flat.map(nameLeft).join(' ').split(' ').filter(Boolean))].sort().join(' ')
  return { traits, by, label: said.join(', ') }
}

/** 'unsure' = the same kind of version, but one of the two does not say which one it is. */
export function sameVersion(a: Version, b: Version): 'yes' | 'no' | 'unsure' {
  if (a.traits.length !== b.traits.length || a.traits.some((t, i) => t !== b.traits[i])) return 'no'
  if (a.by === b.by) return a.traits.length === 0 || a.by ? 'yes' : 'unsure'
  if (!a.by || !b.by) return 'unsure'
  const wa = new Set(a.by.split(' '))
  const wb = new Set(b.by.split(' '))
  const small = wa.size <= wb.size ? wa : wb
  const large = small === wa ? wb : wa
  return [...small].every((w) => large.has(w)) ? 'unsure' : 'no'
}

/** "Damas Gratis, Viru Kumbieron & L-Gante" -> three names. */
export function splitNames(text: string): string[] {
  return text
    .split(/\s*(?:,|;|&|\/|\bfeat\.?|\bft\.?|\bfeaturing\b|\bvs\.?|\sx\s|\sy\s|\sand\s)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean)
}
