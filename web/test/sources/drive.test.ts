import { inspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Cross } from '../../src/sources/connectors/drive/bridge.ts'
import { Drive, type DriveOptions } from '../../src/sources/connectors/drive/connector.ts'
import { googleKeys } from '../../src/sources/connectors/drive/setup.ts'
import { MemoryStore } from '../../src/sources/storage/store.ts'
import { now, text, world } from './fake.ts'

const TOKEN = 'ya29.the-secret-token'
const KEYS = { clientId: '123-x.apps.googleusercontent.com', apiKey: 'key', appId: '123' }
const files = [
  { id: 'one', name: '01 - Los Palmeras - Olvídala.mp3', mimeType: 'audio/mpeg', sizeBytes: 5 },
  { id: 'two', name: 'viejo.wma', mimeType: 'audio/x-ms-wma', resourceKey: '0-abc' },
]

function drive(over: Partial<DriveOptions> = {}) {
  const asked: { url: string; headers: Record<string, string> }[] = []
  let time = 0
  const cross = vi.fn<Cross>(async (want) => ({ token: TOKEN, expiresInSec: 3600, files: want === 'songs' ? files : [] }))
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    asked.push({ url, headers: init?.headers as Record<string, string> })
    return new Response('bytes', { headers: { 'content-type': 'audio/mpeg' } })
  })
  const c = new Drive({
    keys: KEYS,
    cross,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now: () => time,
    canPlay: () => true,
    read: async (_url, _headers, name) =>
      name.endsWith('.wma')
        ? { why: 'este navegador no entiende WMA' }
        : {
            song: {
              track: { title: 'Olvídala', artists: ['Los Palmeras'], durationSec: 200 },
              mimeType: 'audio/mpeg',
              video: false,
            },
          },
    ...over,
  })
  return { c, cross, fetch, asked, pass: (ms: number) => (time += ms) }
}
afterEach(() => vi.restoreAllMocks())

describe('Google Drive', () => {
  it('says what it is missing until the owner of the app creates the keys', async () => {
    expect(googleKeys({} as ImportMetaEnv)).toBeNull()
    expect(
      googleKeys({
        VITE_GOOGLE_CLIENT_ID: '123-x.apps.googleusercontent.com',
        VITE_GOOGLE_API_KEY: 'key',
      } as unknown as ImportMetaEnv),
    ).toEqual(KEYS)
    const { c, cross } = drive({ keys: null })
    expect(c.status()).toMatchObject({ state: 'needs-setup' })
    expect(await c.connect()).toMatchObject({ state: 'needs-setup' })
    expect(cross).not.toHaveBeenCalled()
  })

  it('brings the songs that were chosen, with their tags, and leaves out what cannot be played', async () => {
    const { c } = drive()
    expect(c.status()).toEqual({ state: 'disconnected' })
    const { tracks, refused } = await c.pick()
    expect(tracks).toEqual([
      {
        id: 'one',
        title: 'Olvídala',
        artists: ['Los Palmeras'],
        durationSec: 200,
        sizeBytes: 5,
        mimeType: 'audio/mpeg',
        artworkUrl: undefined,
        playable: true,
      },
    ])
    expect(refused).toEqual([{ name: 'viejo.wma', why: 'este navegador no entiende WMA' }])
    expect(c.status()).toEqual({ state: 'ready', expiresAt: 3_540_000 })
  })

  it('goes by the name of the file when the tags cannot be read from afar', async () => {
    const { c } = drive({ read: () => Promise.reject(new TypeError('Failed to fetch')) })
    expect((await c.pick()).tracks).toMatchObject([
      { id: 'one', title: 'Los Palmeras - Olvídala' },
      { id: 'two~0-abc', title: 'viejo' },
    ])
  })

  it('fetches a song itself, with the permission in a header', async () => {
    const { c, asked } = drive()
    await c.pick()
    expect(await c.getPlayable('one', { purpose: 'deck' })).toMatchObject({ kind: 'blob', mimeType: 'audio/mpeg' })
    await c.getPlayable('two~0-abc', { purpose: 'deck' })
    expect(asked).toEqual([
      {
        url: 'https://www.googleapis.com/drive/v3/files/one?alt=media&supportsAllDrives=true',
        headers: { Authorization: `Bearer ${TOKEN}` },
      },
      {
        url: 'https://www.googleapis.com/drive/v3/files/two?alt=media&supportsAllDrives=true',
        headers: { Authorization: `Bearer ${TOKEN}`, 'X-Goog-Drive-Resource-Keys': 'two/0-abc' },
      },
    ])
  })

  it('knows when the permission runs out, asks Google for nothing after that, and one tap brings it back', async () => {
    const { c, asked, pass, cross } = drive()
    await c.connect()
    pass(3_540_001)
    expect(c.status()).toEqual({ state: 'expired' })
    await expect(c.getPlayable('one', { purpose: 'deck' })).rejects.toMatchObject({ code: 'unauthorised' })
    expect(asked).toEqual([])
    expect(await c.connect()).toMatchObject({ state: 'ready' })
    expect(cross.mock.calls.map(([want]) => want)).toEqual(['token', 'token'])
  })

  it('believes Google over its own clock', async () => {
    const { c, fetch } = drive()
    await c.connect()
    const told: string[] = []
    c.onStatus((s) => told.push(s.state))
    fetch.mockResolvedValueOnce(new Response('', { status: 401 }))
    await expect(c.getPlayable('one', { purpose: 'deck' })).rejects.toMatchObject({ code: 'unauthorised' })
    expect(told).toEqual(['expired'])
  })

  it('closing the window is not an error, and nothing changes', async () => {
    const { c } = drive({ cross: async () => null })
    expect(await c.pick()).toEqual({ tracks: [], refused: [] })
    expect(await c.connect()).toEqual({ state: 'disconnected' })
  })

  it('gives the permission back when disconnected', async () => {
    const { c, fetch } = drive()
    await c.connect()
    await c.disconnect()
    expect(c.status()).toEqual({ state: 'disconnected' })
    const [url, init] = fetch.mock.calls.at(-1)!
    expect(url).not.toContain(TOKEN)
    expect(String(init!.body)).toBe(`token=${TOKEN}`)
  })
})

describe('the permission', () => {
  it('is nowhere but inside the connector: not stored, not logged, not in what the app gets', async () => {
    const logs: unknown[] = []
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...a) => void logs.push(a))
    // Plain functions: the test's own mocks remember everything they are given.
    let status = 200
    const { c } = drive({
      cross: async () => ({ token: TOKEN, expiresInSec: 3600, files }),
      fetch: (async () => new Response('bytes', { status })) as unknown as typeof globalThis.fetch,
    })
    const store = new MemoryStore()
    const { library } = await world([c], { store })
    const [t] = await library.pick('drive')
    const audio = await library.openForDeck(t.id, now())
    status = 500
    const failure = await library.openForDeck(t.id, now()).catch((e: Error) => [e.message, String(e.cause), e.stack])
    await library.settled()
    const stored = await Promise.all(
      (['settings', 'links', 'recordings', 'plugins', 'files', 'scans', 'measures'] as const).map((table) => store.all(table)),
    )
    const everything =
      inspect([logs, stored, library.sources(), t, audio, failure, c], { depth: 9, showHidden: true }) + text(library.unseal(audio))
    expect(everything).toContain('Olvídala')
    expect(everything).not.toContain(TOKEN)
    expect(JSON.stringify(Object.entries(globalThis.localStorage ?? {}))).not.toContain(TOKEN)
  })
})
