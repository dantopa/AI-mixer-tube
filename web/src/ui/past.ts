import { signal } from '@preact/signals'
import type { Booth } from '../app/booth.ts'

/** The person asked to see everything that has already played. */
export const showPast = signal(false)

/** Fewer than this are not worth hiding. */
const FEW = 4

/** How many songs at the top of the set are kept out of sight: a radio leaves hundreds behind. The last one played stays. */
export function pastOf(booth: Booth): number {
  const past = booth.songs.value.findIndex((s) => s.id === booth.leading.value) - 1
  return past < FEW || showPast.value ? 0 : past
}
