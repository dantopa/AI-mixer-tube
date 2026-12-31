/** Can this browser decode it? Asked with the exact codec, and answered without decoding anything. */
export type CanPlay = (mimeType: string) => boolean

export const browserCanPlay: CanPlay = (mimeType) => mimeType !== '' && document.createElement('audio').canPlayType(mimeType) !== ''

/** Names for what the media library could not open, or this browser cannot decode. People know their files by these. */

const SIGNATURES: [name: string, offset: number, bytes: string][] = [
  ['WMA', 0, '\x30\x26\xb2\x75\x8e\x66\xcf\x11'],
  ['AIFF', 8, 'AIF'],
  ['APE (Monkey’s Audio)', 0, 'MAC '],
  ['WavPack', 0, 'wvpk'],
  ['DSD', 0, 'DSD '],
  ['DSD', 0, 'FRM8'],
  ['Musepack', 0, 'MPCK'],
  ['Musepack', 0, 'MP+'],
  ['TTA', 0, 'TTA1'],
  ['AMR', 0, '#!AMR'],
  ['CAF', 0, 'caff'],
  ['MIDI', 0, 'MThd'],
]

/** Formats some browsers play although the media library does not know them, and how to ask. */
export const PERHAPS: Record<string, string> = { AIFF: 'audio/aiff', CAF: 'audio/x-caf' }

const CODECS: Record<string, string> = {
  alac: 'Apple Lossless (ALAC)',
  ac3: 'Dolby Digital',
  eac3: 'Dolby Digital Plus',
  dts: 'DTS',
  truehd: 'Dolby TrueHD',
  opus: 'Opus',
  vorbis: 'Vorbis',
  flac: 'FLAC',
  aac: 'AAC',
  mp3: 'MP3',
}

export function signatureOf(head: Uint8Array): string | undefined {
  const at = (offset: number, bytes: string) => [...bytes].every((c, i) => head[offset + i] === c.charCodeAt(0))
  return SIGNATURES.find(([, offset, bytes]) => at(offset, bytes))?.[0]
}

export const codecName = (codec: string | null, fourCc: unknown, format: string): string =>
  CODECS[codec ?? String(fourCc)] ?? `${format} con un códec raro`

export const NOT_MUSIC = 'no es un archivo de música'
export const SILENT_VIDEO = 'es un video mudo'
export const PROTECTED = 'está protegido contra copia y no se puede abrir'
export const cannotDecode = (format: string) => `este navegador no entiende ${format}. Pasalo a MP3 y lo agarro`

/** "03 - Los_Palmeras - Bombón asesino.mp3" -> "Los Palmeras - Bombón asesino". */
export function titleFrom(fileName: string): string {
  const bare = fileName.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_+/g, ' ')
  const name = bare
    .replace(/^\s*\d{1,3}\s*[.\-–)]*\s+(?=\S)/, '')
    .replace(/\s+/g, ' ')
    .trim()
  return name || bare.trim() || fileName
}
