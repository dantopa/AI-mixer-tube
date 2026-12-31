import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  type MetadataTags,
  type Source,
} from 'mediabunny'
import type { SourceTrack } from '../contract.ts'
import { parseKey } from '../mapping/keys.ts'
import { cannotDecode, codecName, NOT_MUSIC, PERHAPS, PROTECTED, signatureOf, SILENT_VIDEO, titleFrom, type CanPlay } from './formats.ts'

/** Reads what is inside a file. Loaded only when there are files to read: the media library is as big as the whole app. */

export interface Song {
  track: Omit<SourceTrack, 'id' | 'playable'>
  /** What the decoder will be given: for a video, only its audio. */
  mimeType: string
  video: boolean
  picture?: Blob
}

export type Reading = { song: Song } | { why: string }

export async function read(file: Blob, name: string, canPlay: CanPlay): Promise<Reading> {
  return readFrom(new BlobSource(file), name, canPlay, async () => new Uint8Array(await file.slice(0, 16).arrayBuffer()))
}

/** The same for a file that is somewhere else and is read a piece at a time. */
export async function readFrom(source: Source, name: string, canPlay: CanPlay, head: () => Promise<Uint8Array>): Promise<Reading> {
  const input = new Input({ formats: ALL_FORMATS, source })
  try {
    if (!(await input.canRead())) {
      const format = signatureOf(await head())
      if (format && canPlay(PERHAPS[format] ?? ''))
        return { song: { track: { title: titleFrom(name), artists: [] }, mimeType: PERHAPS[format], video: false } }
      return { why: format ? cannotDecode(format) : NOT_MUSIC }
    }
    const audio = await input.getPrimaryAudioTrack()
    const video = (await input.getPrimaryVideoTrack()) !== null
    if (!audio) return { why: video ? SILENT_VIDEO : NOT_MUSIC }
    const format = (await input.getFormat()).name
    const fourCc = await audio.getInternalCodecId()
    if (fourCc === 'drms' || fourCc === 'enca') return { why: PROTECTED }
    const codec = await audio.getCodec()
    const mimeType = video ? `audio/mp4; codecs="${await audio.getCodecParameterString()}"` : await input.getMimeType()
    if (!canPlay(codec === null && fourCc === 'alac' ? 'audio/mp4; codecs="alac"' : codec === null ? '' : mimeType))
      return { why: cannotDecode(codecName(codec, fourCc, format)) }
    const tags = await input.getMetadataTags()
    return {
      song: {
        track: { ...describe(tags, name), durationSec: (await input.getDurationFromMetadata()) ?? (await input.computeDuration()) },
        mimeType,
        video,
        picture: pictureOf(tags),
      },
    }
  } catch {
    // It said it was one thing and turned out to be another, or it was cut short.
    return { why: 'está roto o incompleto' }
  } finally {
    input.dispose()
  }
}

/** The audio of a video as a file of its own, copied as it is. The same video always gives the same bytes. */
export async function audioOf(video: Blob): Promise<Blob> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(video) })
  const target = new BufferTarget()
  try {
    const conversion = await Conversion.init({
      input,
      output: new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target }),
      tracks: 'primary',
      video: { discard: true },
      copy: { mode: 'forced', shiftTolerance: Infinity },
      // By default it writes down today's date, and then no two copies would have the same name.
      tags: { creationTime: null },
      showWarnings: false,
    })
    await conversion.execute()
    return new Blob([target.buffer!], { type: 'audio/mp4' })
  } finally {
    input.dispose()
  }
}

function describe(tags: MetadataTags, fileName: string): Pick<SourceTrack, 'title' | 'artists'> & Partial<SourceTrack> {
  const raw = tags.raw ?? {}
  const said = (...names: string[]) => {
    for (const [key, value] of Object.entries(raw)) if (names.includes(key.toLowerCase())) return one(value)
    // ID3 keeps whatever has no field of its own in one that holds many.
    const own = raw.TXXX
    if (own && typeof own === 'object')
      for (const [key, value] of Object.entries(own)) if (names.includes(key.toLowerCase())) return one(value)
    return undefined
  }
  const several = (raw.ARTIST ?? raw.artist) as unknown
  const artists = (Array.isArray(several) ? several.map(String) : (tags.artist ?? '').split('\0')).map((a) => a.trim()).filter(Boolean)
  const key = said('tkey', 'initialkey', 'initial key', 'key')
  const isrc = said('tsrc', 'isrc')
  const bpm = tags.beatsPerMinute ?? Number(said('tbpm', 'bpm'))
  return {
    title: tags.title?.trim() || titleFrom(fileName),
    artists,
    ...(tags.album && { album: tags.album.trim() }),
    ...(tags.albumArtist && { albumArtist: tags.albumArtist.trim() }),
    ...(tags.date && { year: tags.date.getUTCFullYear() }),
    ...(isrc && /^[a-z]{2}-?[a-z0-9]{3}-?\d{2}-?\d{5}$/i.test(isrc) && { isrc }),
    ...withMbid(recordingId(raw.UFID) ?? said('musicbrainz_trackid', 'musicbrainz track id')),
    ...(bpm > 20 && bpm < 400 && { bpm }),
    ...(key && { key: parseKey(key) }),
  }
}

/** MusicBrainz' own taggers write the recording in ID3 as "http://musicbrainz.org", a zero, and the id. */
function recordingId(frame: unknown): string | undefined {
  for (const bytes of Array.isArray(frame) ? frame : [frame]) {
    if (!(bytes instanceof Uint8Array)) continue
    const [owner, id] = String.fromCharCode(...bytes).split('\0')
    if (owner === 'http://musicbrainz.org') return id
  }
  return undefined
}

const withMbid = (id?: string) => (id && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? { mbid: id.toLowerCase() } : {})

const one = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined

function pictureOf(tags: MetadataTags): Blob | undefined {
  const picture = tags.images?.find((i) => i.kind === 'coverFront') ?? tags.images?.[0]
  return picture && new Blob([picture.data as Uint8Array<ArrayBuffer>], { type: picture.mimeType })
}
