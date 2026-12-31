import type { Cache, Kept } from './cache.ts'
import { createHandler, PUBLIC_MUSICBRAINZ } from './handler.ts'

/**
 * The backend on Cloudflare. One object for the whole app holds the line to MusicBrainz and the answers already given: a
 * Worker runs in many places at once, and one request per second only means something if everybody stands in one line.
 */

/** The little of Cloudflare's own types that is used here. */
interface Fetcher {
  fetch(request: Request): Promise<Response>
}
interface Env {
  ASSETS: Fetcher
  MUSICBRAINZ: { getByName(name: string): Fetcher }
  MB_CONTACT?: string
  MB_BASE?: string
  MB_RATE?: string
  APP?: string
  ORIGINS?: string
}
interface Sql {
  exec(query: string, ...values: (string | number)[]): { toArray(): Record<string, string | number>[] }
}
interface State {
  storage: { sql: Sql; getAlarm(): Promise<number | null>; setAlarm(time: number): Promise<void> }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return new URL(request.url).pathname.startsWith('/api/')
      ? env.MUSICBRAINZ.getByName('everybody').fetch(request)
      : env.ASSETS.fetch(request)
  },
}

const DAY = 86_400_000

/** Named in wrangler.jsonc. */
export class MusicBrainz {
  private readonly state: State
  private readonly handler: (request: Request) => Promise<Response>

  constructor(state: State, env: Env) {
    this.state = state
    const { sql } = state.storage
    sql.exec('CREATE TABLE IF NOT EXISTS kept (key TEXT PRIMARY KEY, body TEXT NOT NULL, until INTEGER NOT NULL)')
    this.handler = createHandler(
      {
        base: env.MB_BASE || PUBLIC_MUSICBRAINZ,
        rate: Number(env.MB_RATE) || 1,
        contact: env.MB_CONTACT ?? '',
        app: env.APP || 'Bagracho/0.1',
        origins: (env.ORIGINS ?? '').split(/[\s,]+/).filter(Boolean),
      },
      new SqlCache(sql),
    )
  }

  async fetch(request: Request): Promise<Response> {
    const response = await this.handler(request)
    if ((await this.state.storage.getAlarm()) === null) await this.state.storage.setAlarm(Date.now() + DAY)
    return response
  }

  /** Once a day, while it is in use: throws away what is out of date. */
  alarm(): void {
    this.state.storage.sql.exec('DELETE FROM kept WHERE until < ?', Date.now())
  }
}

class SqlCache implements Cache {
  private readonly sql: Sql

  constructor(sql: Sql) {
    this.sql = sql
  }

  get(key: string): Kept | undefined {
    const [row] = this.sql.exec('SELECT body, until FROM kept WHERE key = ?', key).toArray()
    return row && { body: String(row.body), until: Number(row.until) }
  }

  put(key: string, { body, until }: Kept): void {
    this.sql.exec('INSERT OR REPLACE INTO kept (key, body, until) VALUES (?, ?, ?)', key, body, until)
  }
}
