import { describe, expect, it, vi } from 'vitest'
import { Audius, forbidsMixing, type AudiusTrack } from '../../src/sources/connectors/audius/connector.ts'
import { audius } from '../../src/sources/connectors/audius/setup.ts'

/** In the shape the API really answers (sampled on 2026-12-31), with invented songs. */
const track = (over: Partial<AudiusTrack> = {}): AudiusTrack => ({
  id: 'dKdzP',
  title: 'Cumbia del test (Raztha Remix)',
  user: { name: 'Raztha' },
  collaborators: [],
  duration: 230,
  permalink: '/raztha/cumbia-del-test',
  genre: 'Electronic',
  license: null,
  isrc: 'ARF410300123',
  bpm: 150.1,
  musical_key: 'G flat minor',
  release_date: '2022-03-04T02:01:00Z',
  artwork: {
    '150x150': 'https://node.example/content/x/150x150.jpg',
    '480x480': 'https://node.example/content/x/480x480.jpg',
    mirrors: ['https://other.example'],
  },
  album_backlink: null,
  remix_of: { tracks: [] },
  cover_original_song_title: null,
  is_streamable: true,
  is_available: true,
  is_delete: false,
  is_stream_gated: false,
  allowed_api_keys: null,
  access: { stream: true },
  ...over,
})
const answering = (data: unknown, status = 200) => {
  const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify({ data }), { status }))
  return { fetch, source: new Audius({ mix: true, fetch: fetch as unknown as typeof globalThis.fetch }) }
}
const one = async (over: Partial<AudiusTrack>) => (await answering([track(over)]).source.search({ text: 'x' })).tracks[0]

describe('Audius', () => {
  it('translates a track, with whom to credit', async () => {
    expect(await one({})).toEqual({
      id: 'dKdzP',
      title: 'Cumbia del test (Raztha Remix)',
      artists: ['Raztha'],
      year: 2022,
      durationSec: 230,
      sizeBytes: 9_200_000,
      isrc: 'ARF410300123',
      artworkUrl: 'https://creatornode.audius.co/content/x/480x480.jpg',
      bpm: 150.1,
      key: { tonic: 6, mode: 'minor' },
      mimeType: 'audio/mpeg',
      playable: true,
      credit: { text: 'Cumbia del test (Raztha Remix), de Raztha, en Audius', url: 'https://audius.co/raztha/cumbia-del-test' },
    })
  })

  it('says that something is a remix even when its title does not', async () => {
    expect(await one({ title: 'Cumbia del test', remix_of: { tracks: [{}] } })).toMatchObject({ versionNote: 'remix' })
  })

  it('asks for what it is told and nothing about who is asking', async () => {
    const { fetch, source } = answering(Array.from({ length: 2 }, (_, i) => track({ id: `t${i}` })))
    const signal = new AbortController().signal
    expect((await source.search({ text: 'cumbia & más', limit: 2, cursor: '4' }, signal)).next).toBe('6')
    expect(fetch).toHaveBeenCalledWith('https://api.audius.co/v1/tracks/search?query=cumbia+%26+m%C3%A1s&limit=2&offset=4', { signal })
    expect((await source.search({ text: 'x', limit: 3 })).next).toBeUndefined()
  })

  it('may be mixed only with the switch on', () => {
    expect(new Audius({ mix: false }).capabilities).toMatchObject({ canMix: false, keep: 'session' })
    expect(new Audius({ mix: true }).capabilities).toMatchObject({ canMix: true, keep: 'session' })
  })

  it('never mixes what its author did not allow, switch or no switch', async () => {
    for (const [licence, forbidden] of [
      ['All rights reserved', true],
      ['Attribution-NoDerivs CC BY-ND', true],
      ['Attribution-NonCommercial-NoDerivs CC BY-NC-ND', true],
      ['Attribution CC BY', false],
      ['Attribution-ShareAlike CC BY-SA', false],
      ['Attribution-NonCommercial-ShareAlike CC BY-NC-SA', false],
      [undefined, false],
    ] as const) {
      expect(forbidsMixing(licence), licence).toBe(forbidden)
      expect((await one({ license: licence ?? null })).mixBlock, licence).toBe(forbidden ? 'licence' : undefined)
    }
  })

  it('what is locked, taken down or reserved for other apps cannot be played', async () => {
    expect(await one({ is_stream_gated: true, access: { stream: false } })).toMatchObject({ playable: false, mixBlock: 'gated' })
    expect(await one({ is_streamable: false })).toMatchObject({ playable: false })
    expect(await one({ is_available: false })).toMatchObject({ playable: false })
    expect(await one({ allowed_api_keys: ['somebody'] })).toMatchObject({ playable: false })
    expect((await answering([track({ is_delete: true })]).source.search({ text: 'x' })).tracks).toEqual([])
  })

  it('gives the address of the song, which needs no secret', async () => {
    expect(await answering([]).source.getPlayable('a/b')).toEqual({
      kind: 'audio',
      url: 'https://api.audius.co/v1/tracks/a%2Fb/stream',
      mimeType: 'audio/mpeg',
    })
  })

  it('fails in terms the app understands', async () => {
    await expect(answering([], 429).source.search({ text: 'x' })).rejects.toMatchObject({ code: 'rate-limited' })
    await expect(answering([], 500).source.search({ text: 'x' })).rejects.toMatchObject({ code: 'broken' })
    await expect(answering('?').source.search({ text: 'x' })).rejects.toMatchObject({ code: 'broken' })
  })
})

describe('the switch', () => {
  it('is on while developing, off in what the public gets, and can be turned on when there is an answer', () => {
    expect(audius().capabilities.canMix).toBe(true)
    vi.stubEnv('DEV', false)
    expect(audius().capabilities.canMix).toBe(false)
    vi.stubEnv('VITE_AUDIUS_MIX', 'on')
    expect(audius().capabilities.canMix).toBe(true)
    vi.unstubAllEnvs()
  })
})
