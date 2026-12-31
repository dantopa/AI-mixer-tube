import type { Answer, OfficialRecording } from '../../../server/api.ts'
import { httpError, SourceError, withTimeout } from '../errors.ts'

export type { OfficialRecording }

export type MetadataQuestion = { mbid: string } | { isrc: string } | { artist: string; title: string }

/**
 * Asks our own small backend (`web/server`) for official names. It is the one that talks to MusicBrainz, which takes about
 * one request a second and wants to know who is asking; here it may be slow, busy or not exist at all, and nothing waits.
 */
export class MetadataClient {
  private readonly address: string
  private readonly fetch: typeof fetch

  /** [address]: where the backend's `/api` is. "/api" when it is served together with the app. */
  constructor(address: string, fetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis)) {
    this.address = address.replace(/\/$/, '')
    this.fetch = fetch
  }

  async find(question: MetadataQuestion, signal?: AbortSignal): Promise<OfficialRecording[]> {
    const response = await this.fetch(`${this.address}/recordings?${new URLSearchParams({ ...question })}`, {
      signal: withTimeout(60_000, signal),
    })
    const failure = httpError(response, 'the metadata service')
    if (failure) throw failure
    const { recordings } = (await response.json()) as Partial<Answer>
    if (!Array.isArray(recordings)) throw new SourceError('broken', 'the metadata service answered something else')
    return recordings
  }
}

/** Covers come straight from the Cover Art Archive: they are asked for by the browser, never kept by us. */
export const coverOf = (releaseGroup: string) => `https://coverartarchive.org/release-group/${releaseGroup}/front-500`
