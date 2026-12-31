import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Answer, Refusal } from '../../server/api.ts'
import { MemoryCache } from '../../server/cache.ts'
import { createHandler, type Config } from '../../server/handler.ts'
import { addressOf, readRecordings } from '../../server/musicbrainz.ts'
import { Full, Queue, type Clock } from '../../server/queue.ts'
import { MetadataClient } from '../../src/sources/metadata/client.ts'

/** Search and lookup answers with the shapes of MusicBrainz's own documentation (its "Search" and "Examples" pages). */
const SEARCH = {
  created: '2017-02-23T14:31:36.889Z',
  count: 1,
  offset: 0,
  recordings: [
    {
      id: '026fa041-3917-4c73-9079-ed16e36f20f8',
      score: '100',
      title: 'Blow Your Mind (Mwah)',
      length: 178000,
      video: null,
      'artist-credit': [{ artist: { id: '6f1a58bf-9b1b-49cf-a44a-6cefad7ae04f', name: 'Dua Lipa', 'sort-name': 'Lipa, Dua' } }],
      'first-release-date': '2016-08-26',
      releases: [
        {
          id: 'r2',
          title: 'Now That’s What I Call Music! 95',
          status: 'Official',
          'release-group': {
            id: '071a007b-b9cf-4e22-8646-03c30fc8dd87',
            'primary-type': 'Album',
            'secondary-types': ['Compilation'],
          },
          date: '2016-11-18',
          country: 'GB',
        },
        {
          id: 'r3',
          title: 'Dua Lipa (promo)',
          status: 'Promotion',
          'release-group': { id: 'aaaaaaaa-0000-4000-8000-000000000001', title: 'Dua Lipa sampler', 'primary-type': 'Album' },
          date: '2015',
        },
        {
          id: 'r1',
          title: 'Blow Your Mind (Mwah)',
          status: 'Official',
          'release-group': { id: '4a45bfa5-eb1e-49eb-a20c-1021389b2121', 'primary-type': 'Single' },
          date: '2016-08-26',
          country: 'XW',
        },
        {
          id: 'r4',
          title: 'Dua Lipa',
          status: 'Official',
          'release-group': { id: 'aaaaaaaa-0000-4000-8000-000000000002', title: 'Dua Lipa', 'primary-type': 'Album' },
          date: '2018-10-19',
        },
        {
          id: 'r5',
          title: 'Dua Lipa',
          status: 'Official',
          'release-group': { id: 'aaaaaaaa-0000-4000-8000-000000000002', title: 'Dua Lipa', 'primary-type': 'Album' },
          date: '2017-06-02',
        },
      ],
      isrcs: [{ id: 'GBAHT1600302' }, { id: 'GBAHT1600331' }],
      tags: [{ count: 1, name: 'electropop' }],
    },
  ],
}
const LOOKUP = {
  id: 'b9ad642e-b012-41c7-b72a-42cf4911f9ff',
  title: 'LAST ANGEL',
  'artist-credit': [
    {
      name: '倖田來未',
      joinphrase: ' feat. ',
      artist: { id: '455641ea-fff4-49f6-8fb4-49f961d8f1ac', name: '倖田來未', disambiguation: '', 'sort-name': 'Koda, Kumi' },
    },
    {
      name: '東方神起',
      joinphrase: '',
      artist: { id: '05cbaf37-6dc2-4f71-a0ce-d633447d90c3', name: '東方神起', disambiguation: '', 'sort-name': 'Tohoshinki' },
    },
  ],
  disambiguation: 'album version',
  length: 230000,
  video: false,
  isrcs: ['JPB600760301'],
  releases: [],
  genres: [{ name: 'j-pop' }],
  rating: { value: 5 },
}

describe('reading MusicBrainz', () => {
  it('takes the central data of a search, and nothing with another licence', () => {
    expect(readRecordings(SEARCH)).toEqual([
      {
        mbid: '026fa041-3917-4c73-9079-ed16e36f20f8',
        title: 'Blow Your Mind (Mwah)',
        artists: [{ mbid: '6f1a58bf-9b1b-49cf-a44a-6cefad7ae04f', name: 'Dua Lipa' }],
        durationSec: 178,
        isrcs: ['GBAHT1600302', 'GBAHT1600331'],
        // Not the compilation, nor the single, nor the promo that came out before; and the year it first came out.
        album: { mbid: 'aaaaaaaa-0000-4000-8000-000000000002', title: 'Dua Lipa', year: 2017 },
      },
    ])
    const without = (...ids: string[]) =>
      readRecordings({
        recordings: [{ ...SEARCH.recordings[0], releases: SEARCH.recordings[0].releases.filter((r) => !ids.includes(r.id)) }],
      })[0].album?.title
    expect(without('r4', 'r5')).toBe('Blow Your Mind (Mwah)')
    expect(without('r4', 'r5', 'r1')).toBe('Now That’s What I Call Music! 95')
    expect(without('r4', 'r5', 'r1', 'r2')).toBe('Dua Lipa sampler')
    expect(without('r1', 'r2', 'r3', 'r4', 'r5')).toBeUndefined()
  })

  it('takes a lookup as well', () => {
    const [r] = readRecordings(LOOKUP)
    expect(r).toMatchObject({ title: 'LAST ANGEL', disambiguation: 'album version', isrcs: ['JPB600760301'], durationSec: 230 })
    expect(r.artists.map((a) => a.name)).toEqual(['倖田來未', '東方神起'])
    expect(r).not.toHaveProperty('album')
    expect(JSON.stringify(r)).not.toMatch(/genre|rating|pop/)
    expect(() => readRecordings({ error: 'busy' })).toThrow()
    expect(() => readRecordings(null)).toThrow()
  })

  it('asks in a way no title can break', () => {
    const query = (title: string, artist: string) =>
      new URL(addressOf({ by: 'names', title, artist }), 'https://x/').searchParams.get('query')
    expect(query('muchacha triste', 'los fantasmas del caribe')).toBe(
      'recording:(muchacha AND triste) AND artist:(los OR fantasmas OR del OR caribe)',
    )
    expect(query('No OR Not) isrc:*', '')).toBe('recording:(no AND or AND not AND isrc)')
    expect(query('÷', 'ed sheeran')).toBe('recording:"÷" AND artist:(ed OR sheeran)')
    expect(query('"\\"', '')).toBe('recording:"\\"\\\\\\""')
  })
})

/** Time that only passes when somebody sleeps. */
function toyClock(): Clock & { time: number } {
  return {
    time: 0,
    now() {
      return this.time
    },
    async sleep(ms) {
      this.time += ms
    },
  }
}

describe('the line', () => {
  it('lets one through per second, in order, and goes on after a failure', async () => {
    const clock = toyClock()
    const queue = new Queue(1000, 10, clock)
    const started: number[] = []
    const jobs = [1, 2, 3, 4].map((n) =>
      queue.run(async () => {
        started.push(clock.time)
        if (n === 2) throw new Error('no')
        return n
      }),
    )
    expect((await Promise.allSettled(jobs)).map((r) => (r.status === 'fulfilled' ? r.value : 'failed'))).toEqual([1, 'failed', 3, 4])
    expect(started).toEqual([0, 1000, 2000, 3000])
  })

  it('stops for everybody when asked to, and turns people away when it is too long', async () => {
    const clock = toyClock()
    const queue = new Queue(1000, 2, clock)
    queue.pause(5000)
    const first = queue.run(async () => clock.time)
    const second = queue.run(async () => clock.time)
    expect(() => queue.run(async () => 0)).toThrow(Full)
    expect(queue.wait()).toBe(7)
    expect([await first, await second]).toEqual([5000, 6000])
  })
})

const CONFIG: Config = {
  base: 'https://mb.test/ws/2/',
  rate: 1,
  contact: 'https://proyecto.test',
  app: 'App/1.0',
  origins: ['https://amiga.test'],
}

describe('the backend', () => {
  let clock: ReturnType<typeof toyClock>
  let asked: { url: string; headers: Headers }[]
  let answers: (() => Response | Promise<Response>)[]
  beforeEach(() => {
    clock = toyClock()
    asked = []
    answers = []
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  const ok = (body: unknown) => () => Response.json(body)
  const make = (config: Partial<Config> = {}, cache = new MemoryCache()) =>
    createHandler({ ...CONFIG, ...config }, cache, {
      clock,
      fetch: (async (url: string, init: RequestInit) => {
        asked.push({ url, headers: new Headers(init.headers) })
        return (answers.shift() ?? ok({ recordings: [] }))()
      }) as typeof fetch,
    })
  const get = async (handler: ReturnType<typeof make>, query: string, headers: Record<string, string> = {}) => {
    const r = await handler(new Request(`https://app.test/api/recordings?${query}`, { headers }))
    return { status: r.status, headers: r.headers, body: (await r.json()) as Answer & Refusal }
  }

  it('says who is asking, as MusicBrainz wants it, and never without a contact', async () => {
    answers = [ok(SEARCH)]
    const r = await get(make(), 'isrc=gb-aht-16-00302')
    expect(r.body.recordings[0].title).toBe('Blow Your Mind (Mwah)')
    expect(asked[0].url).toBe('https://mb.test/ws/2/recording?query=isrc%3AGBAHT1600302&limit=10&fmt=json')
    expect(asked[0].headers.get('user-agent')).toBe('App/1.0 ( https://proyecto.test )')

    asked = []
    const silent = await get(make({ contact: '  ' }), 'isrc=GBAHT1600302')
    expect(silent).toMatchObject({ status: 503, body: { error: 'needs-setup' } })
    // There is no point in insisting today.
    expect(silent.headers.get('retry-after')).toBe('86400')
    expect(asked).toEqual([])
  })

  it('asks once for what was asked before, for as long as it is worth', async () => {
    const handler = make()
    answers = [ok(SEARCH), ok({ recordings: [] }), ok(SEARCH), ok(SEARCH)]
    const found = 'title=Blow Your  Mind&artist=DUA LIPA'
    await get(handler, found)
    expect((await get(handler, 'title=blow your mind&artist=dua lipa')).body.recordings).toHaveLength(1)
    await get(handler, 'title=nadie la conoce')
    await get(handler, 'title=nadie la conoce')
    expect(asked).toHaveLength(2)
    clock.time += 15 * 86_400_000
    await get(handler, found)
    expect(asked).toHaveLength(2)
    expect((await get(handler, 'title=nadie la conoce')).body.recordings).toHaveLength(1)
    clock.time += 80 * 86_400_000
    await get(handler, found)
    expect(asked).toHaveLength(4)
  })

  it('asks once for many people who want the same at the same time', async () => {
    const handler = make()
    answers = [ok(SEARCH)]
    const all = await Promise.all(Array.from({ length: 30 }, () => get(handler, 'isrc=GBAHT1600302')))
    expect(all.every((r) => r.status === 200 && r.body.recordings.length === 1)).toBe(true)
    expect(asked).toHaveLength(1)
  })

  it('stops when MusicBrainz asks for a break, tries again, and does not remember the failure', async () => {
    const busy = (after?: string) => () => new Response('{}', { status: 503, headers: after ? { 'retry-after': after } : {} })
    const handler = make()
    answers = [busy('4'), ok(SEARCH)]
    expect((await get(handler, 'isrc=GBAHT1600302')).status).toBe(200)
    expect(clock.time).toBe(4000)

    answers = [busy(), busy(), busy(), ok(SEARCH)]
    const tired = await get(handler, 'isrc=GBAHT1600331')
    expect(tired).toMatchObject({ status: 503, body: { error: 'busy' } })
    expect(Number(tired.headers.get('retry-after'))).toBeGreaterThanOrEqual(8)
    expect(tired.headers.get('cache-control')).toBe('no-store')
    expect((await get(handler, 'isrc=GBAHT1600331')).status).toBe(200)
  })

  it('turns away the ones who would wait too long, telling them when to come back', async () => {
    const handler = make()
    const all = await Promise.all(Array.from({ length: 25 }, (_, i) => get(handler, `title=tema ${i}`)))
    const away = all.filter((r) => r.status === 503)
    expect(away).toHaveLength(5)
    expect(Number(away[0].headers.get('retry-after'))).toBeGreaterThanOrEqual(20)
    expect(asked).toHaveLength(20)
    expect(clock.time).toBe(19_000)
  })

  it('knows a missing recording from a broken service', async () => {
    const mbid = 'mbid=B9AD642E-b012-41c7-b72a-42cf4911f9ff'
    answers = [() => new Response('{"error":"Not Found"}', { status: 404 })]
    expect((await get(make(), mbid)).body).toEqual({ recordings: [] })
    expect(asked[0].url).toBe(
      'https://mb.test/ws/2/recording/b9ad642e-b012-41c7-b72a-42cf4911f9ff?inc=artist-credits+isrcs+releases+release-groups&fmt=json',
    )
    answers = [
      () => {
        throw new TypeError('no route')
      },
      () => new Response('<html>', { status: 200 }),
      () => new Response('', { status: 500 }),
    ]
    const handler = make()
    for (let i = 0; i < 3; i++) expect(await get(handler, mbid)).toMatchObject({ status: 502, body: { error: 'unreachable' } })
  })

  it('refuses what makes no sense, and pages of other people', async () => {
    const handler = make()
    for (const bad of ['', 'isrc=x', 'mbid=1', 'title=', `title=${'a'.repeat(201)}`, 'artist=solo'])
      expect((await get(handler, bad)).status, bad).toBe(400)
    expect((await handler(new Request('https://app.test/api/otra'))).status).toBe(404)
    expect((await handler(new Request('https://app.test/api/recordings?title=x', { method: 'POST' }))).status).toBe(405)
    expect((await get(handler, 'title=x', { origin: 'https://ajena.test' })).status).toBe(403)
    expect(asked).toEqual([])
    const friend = await get(handler, 'title=x', { origin: 'https://amiga.test' })
    expect([friend.status, friend.headers.get('access-control-allow-origin')]).toEqual([200, 'https://amiga.test'])
    expect((await get(handler, 'title=x', { origin: 'https://app.test' })).status).toBe(200)
  })
})

it('is understood by the app, and understands it', async () => {
  const asked: string[] = []
  const handler = createHandler(CONFIG, new MemoryCache(), {
    clock: toyClock(),
    fetch: (async (url: string) => (
      asked.push(new URL(url).searchParams.get('query') ?? new URL(url).pathname),
      Response.json(SEARCH)
    )) as typeof fetch,
  })
  const client = new MetadataClient('https://app.test/api/', ((url: string, init?: RequestInit) =>
    handler(new Request(url, init))) as typeof fetch)
  expect((await client.find({ artist: 'Dua Lipa', title: 'Blow Your Mind' }))[0].album?.year).toBe(2017)
  await client.find({ isrc: 'GBAHT1600302' })
  await client.find({ mbid: '026fa041-3917-4c73-9079-ed16e36f20f8' })
  expect(asked).toEqual([
    'recording:(blow AND your AND mind) AND artist:(dua OR lipa)',
    'isrc:GBAHT1600302',
    '/ws/2/recording/026fa041-3917-4c73-9079-ed16e36f20f8',
  ])
})
