import {
  CONTRACT_VERSION,
  type Capabilities,
  type ConnectionStatus,
  type Handover,
  type Playable,
  type SourceConnector,
  type SourceTrack,
} from '../../contract.ts'
import { httpError, SourceError } from '../../errors.ts'

/** `public/sampler/songs.json`: a handful of songs whose licence lets anybody mix and share them. */
export interface Sampler {
  name: string
  blurb: string
  credit: { text: string; url: string; licence: string }
  songs: (Pick<SourceTrack, 'id' | 'title' | 'artists' | 'album' | 'year' | 'durationSec' | 'sizeBytes'> & {
    url: string
    cover?: string
  })[]
}

/**
 * Songs to try the app with, for whoever opens it with none at hand. The list is a file next to the page, so whoever
 * publishes the app decides what is in it, or leaves it out.
 */
export class Samples implements SourceConnector {
  readonly id = 'sampler'
  readonly name: string
  readonly blurb: string
  readonly apiVersion = CONTRACT_VERSION
  readonly capabilities: Capabilities = { search: false, libraryScan: false, pick: true, canMix: true, mixWith: 'any', keep: 'forever' }
  private readonly list: Sampler
  private readonly base: string

  constructor(list: Sampler, base: string) {
    this.list = list
    this.base = base
    this.name = list.name
    this.blurb = list.blurb
  }

  /** Null when this copy of the app comes without samples. */
  static async open(address: string, doFetch: typeof fetch): Promise<Samples | null> {
    try {
      const response = await doFetch(address)
      if (httpError(response, 'the samples')) return null
      return new Samples((await response.json()) as Sampler, response.url || address)
    } catch {
      return null
    }
  }

  status(): ConnectionStatus {
    return { state: 'ready' }
  }

  async connect(): Promise<ConnectionStatus> {
    return this.status()
  }

  async disconnect(): Promise<void> {}

  /** There is nothing to choose: all of them. */
  async pick(): Promise<Handover> {
    const { credit } = this.list
    const tracks = this.list.songs.map(({ url: _, cover, ...song }): SourceTrack => ({
      ...song,
      ...(cover && { artworkUrl: this.at(cover) }),
      mimeType: 'audio/mpeg',
      playable: true,
      credit,
    }))
    return { tracks, refused: [] }
  }

  async getPlayable(id: string): Promise<Playable> {
    const song = this.list.songs.find((s) => s.id === id)
    if (!song) throw new SourceError('unavailable', 'it is not among the samples any more')
    return { kind: 'audio', url: this.at(song.url), mimeType: 'audio/mpeg', ...(song.sizeBytes && { sizeBytes: song.sizeBytes }) }
  }

  private at(address: string): string {
    return new URL(address, this.base).href
  }
}
