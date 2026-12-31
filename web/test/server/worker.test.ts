import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import worker, { MusicBrainz } from '../../server/worker.ts'

/** What Cloudflare hands to the object, on top of a real SQLite. The rest was tried in their own runtime (see README.md). */
function state(db: DatabaseSync) {
  const alarms: number[] = []
  const sql = {
    exec(query: string, ...values: (string | number)[]) {
      const rows = db.prepare(query).all(...values) as Record<string, string | number>[]
      return { toArray: () => rows }
    },
  }
  return { alarms, storage: { sql, getAlarm: async () => alarms.at(-1) ?? null, setAlarm: async (t: number) => void alarms.push(t) } }
}

const env = {
  MB_CONTACT: 'https://proyecto.test',
  MB_BASE: 'http://replica.test/ws/2',
  MB_RATE: '50',
  ASSETS: { fetch: async () => new Response('the app') },
}
const ask = (o: MusicBrainz, title: string) => o.fetch(new Request(`https://app.test/api/recordings?title=${title}`)).then((r) => r.json())

describe('the backend on Cloudflare', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('remembers its answers after being shut down, and throws them away once they are old', async () => {
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url)
      return Response.json({ recordings: [{ id: 'r', title: "D'Agostino", 'artist-credit': [], releases: [] }] })
    })
    const db = new DatabaseSync(':memory:')
    const first = state(db)
    const found = await ask(new MusicBrainz(first, { ...env, MUSICBRAINZ: { getByName: () => env.ASSETS } }), 'uno')
    expect(asked[0]).toMatch(/^http:\/\/replica\.test\/ws\/2\/recording\?/)
    expect(first.alarms).toHaveLength(1)

    const again = new MusicBrainz(state(db), { ...env, MUSICBRAINZ: { getByName: () => env.ASSETS } })
    expect(await ask(again, 'uno')).toEqual(found)
    expect(asked).toHaveLength(1)
    const rows = () => (db.prepare('SELECT count(*) AS n FROM kept').get() as { n: number }).n
    again.alarm()
    expect(rows()).toBe(1)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 91 * 86_400_000 })
    again.alarm()
    expect(rows()).toBe(0)
  })

  it('sends everybody to the same line, and everything else to the files of the app', async () => {
    const names: string[] = []
    const MUSICBRAINZ = { getByName: (name: string) => (names.push(name), { fetch: async () => new Response('the line') }) }
    const go = async (path: string) => (await worker.fetch(new Request(`https://app.test${path}`), { ...env, MUSICBRAINZ })).text()
    expect(await go('/api/recordings?title=x')).toBe('the line')
    expect(await go('/api/recordings?title=y')).toBe('the line')
    expect(await go('/index.html')).toBe('the app')
    expect(new Set(names).size).toBe(1)
  })
})
