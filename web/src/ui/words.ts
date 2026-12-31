import type { Failure, Hearing } from '../app/booth.ts'
import type { Key } from '../core/analysis/tonality.ts'
import type { Style } from '../core/mix/transition.ts'

/** Everything the app says, in one place and in one voice. */

export const STYLE_NAMES: Record<Style, string> = {
  blend: 'Fundido',
  wash: 'Marea',
  drop: 'Caída',
  roll: 'Redoble',
  echo: 'Eco',
}

export const STYLE_TELLS: Record<Style, string> = {
  blend: 'El nuevo entra despacito y los bajos cambian de mano en el uno.',
  wash: 'El que se va sube por el filtro y el nuevo lo tapa como la marea.',
  drop: 'Se vacía el último compás y el nuevo cae entero en el uno.',
  roll: 'El último compás repite cada vez más cortito y explota el nuevo.',
  echo: 'Corta seco, queda resonando y arranca el nuevo.',
}

/** 3:07, 1:02:09. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor(s / 60) % 60
  const two = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
}

/** For a screen reader, which would say "tres dos puntos siete". */
export function spoken(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const m = Math.floor(s / 60)
  const parts = []
  if (m > 0) parts.push(`${m} ${m === 1 ? 'minuto' : 'minutos'}`)
  if (s % 60 > 0 || m === 0) parts.push(`${s % 60} ${s % 60 === 1 ? 'segundo' : 'segundos'}`)
  return parts.join(' y ')
}

const NOTES = ['Do', 'Do♯', 'Re', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si']

export function keyInWords(key: Key | null): string | null {
  return key && key.confidence > 0.3 ? `${NOTES[key.tonic]} ${key.minor ? 'menor' : 'mayor'}` : null
}

export const bars = (n: number) => (n === 1 ? '1 compás' : `${Number.isInteger(n) ? n : n.toFixed(1).replace('.', ',')} compases`)

/** +4 %, -1,5 %. */
export function percent(x: number): string {
  const v = Math.round(x * 1000) / 10
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${String(Math.abs(v)).replace('.', ',')} %`
}

export const FAILURES: Record<Failure, string> = {
  format: 'Este navegador no sabe leer ese archivo',
  'no-beat': 'No le encontré un pulso parejo: así no lo puedo enganchar',
  long: 'Dura más de 20 minutos: eso ya es un enganchado entero',
  changed: 'El archivo ya no es el que escuché',
  refused: '',
  error: 'No lo pude abrir',
}

/** What the DJ is doing with a song, in a few words; null when there is nothing to tell. */
export function doing(h: Hearing | undefined): string | null {
  switch (h?.state) {
    case 'queued':
      return 'En la fila'
    case 'opening':
      return h.share > 0 && h.share < 1 ? `Trayéndolo, ${Math.round(h.share * 100)} %` : 'Abriéndolo'
    case 'listening':
      return `Escuchándolo, ${Math.round(h.share * 100)} %`
    case 'failed':
      return FAILURES[h.why] || h.detail
    default:
      return null
  }
}

/** The song's name without the noise uploads carry: "(Video Oficial)", "[HD]", "(Letra)". */
export function plainTitle(title: string): string {
  const clean = title
    .replace(/\s*[([](?:(?:video|audio|clip|v[ií]deo|lyrics?|letra|visuali[sz]er|official|oficial|music|m\/?v|hd|hq|4k)[\s\w]*)[)\]]/gi, '')
    .trim()
  return clean || title
}
