import type { Tune } from '../app/library.ts'

/** The inks of a bailanta poster: loud, on black. Each song gets one and keeps it. */
export interface Ink {
  main: string
  /** Its bass, and anything that has to sit behind. */
  deep: string
  /** Its top end, and text on black. */
  light: string
}

/** In an order where neighbours never look alike. */
export const INKS: Ink[] = [
  { main: '#1cd8d4', deep: '#007270', light: '#c0fcf9' },
  { main: '#fe67a8', deep: '#a82a66', light: '#fde8ef' },
  { main: '#fbd616', deep: '#756202', light: '#faefc2' },
  { main: '#b17eff', deep: '#7444b4', light: '#f1ebff' },
  { main: '#6ae85f', deep: '#077900', light: '#d8f9d4' },
  { main: '#ff7267', deep: '#b02b27', light: '#fee9e6' },
  { main: '#63b9fe', deep: '#0068a5', light: '#e2f1fe' },
]

const given = new Map<string, number>()

/** An ink per song. Two songs in a row never share one: the second borrows another while they are together. */
export function inksOf(songs: Tune[]): Map<string, Ink> {
  const out = new Map<string, Ink>()
  let last = -1
  for (const { id } of songs) {
    let k = given.get(id)
    if (k === undefined) given.set(id, (k = given.size % INKS.length))
    if (k === last) k = (k + 3) % INKS.length
    out.set(id, INKS[k])
    last = k
  }
  return out
}
