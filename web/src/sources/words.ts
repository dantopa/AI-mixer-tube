import type { SourceErrorCode } from './errors.ts'
import type { Refusal } from './resolve/resolve.ts'

/** Everything this layer tells a person, in one place. Each one goes after the name of a source, or stands on its own. */

const REFUSED: Record<Refusal, string> = {
  'no-mixing': 'no deja mezclar, solo escuchar',
  licence: 'la licencia de este tema no deja mezclarlo',
  gated: 'el artista lo tiene bajo llave',
  neighbour: 'no se mezcla con temas de otra fuente',
  off: 'está apagada',
  disconnected: 'falta conectarla',
  expired: 'se le venció el permiso',
  'needs-setup': 'todavía no está configurada',
  failed: 'no está andando',
  gone: 'ya no lo tiene',
}

const WENT_WRONG: Record<SourceErrorCode, string> = {
  unauthorised: 'no nos dio permiso',
  unavailable: 'ya no lo tiene',
  'rate-limited': 'pidió un respiro',
  offline: 'no hay conexión',
  'unsupported-format': 'mandó algo que este navegador no entiende',
  timeout: 'no contestó',
  broken: 'contestó cualquier cosa',
}

export const refusedWords = (r: Refusal) => REFUSED[r]
export const errorWords = (code: SourceErrorCode) => WENT_WRONG[code]

/** "Sonando desde Drive: Audius no contestó". */
export const playingFrom = (name: string, instead: string, why: string) => `Sonando desde ${name}: ${instead} ${why}.`

export const NOT_IN_CATALOGUE = 'Ese tema no está en el catálogo.'
export const NOBODY_HAS_IT = 'No lo tenemos en ningún lado: está en el catálogo, pero sin fuentes.'
export const OTHER_BYTES = 'Ese archivo cambió desde la última vez.'

/** Why it cannot go on a deck, source by source. */
export function cannotMix(reasons: { name: string; why: string }[], listenable: boolean): string {
  const each = reasons.map((r) => `${r.name}: ${r.why}`).join('. ')
  return `No lo puedo mezclar. ${each}.${listenable ? ' Pero escucharlo, se puede.' : ''}`
}

export const cannotListen = (reasons: { name: string; why: string }[]) => `No lo puedo hacer sonar. ${reasons.map((r) => `${r.name}: ${r.why}`).join('. ')}.`

export const EXPIRED = 'Se venció el permiso. Un toque y sigue.'
export const OF_YOURS = 'Una fuente que agregaste vos.'
export const NOT_SAVED = 'No pude guardar los últimos cambios: a este navegador no le queda lugar o no me deja escribir.'
