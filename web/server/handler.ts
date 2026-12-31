import type { Answer, Refusal } from './api.ts'
import type { Cache } from './cache.ts'
import { addressOf, readRecordings, type Question } from './musicbrainz.ts'
import { Full, Queue, realClock, type Clock } from './queue.ts'

export interface Config {
  /** Where MusicBrainz is: the public one, or a copy of our own. */
  base: string
  /** Requests per second it takes. The public one, exactly one. */
  rate: number
  /** Site or mail of whoever answers for this app. MusicBrainz asks for it: without it, nothing is sent. */
  contact: string
  /** Name and version of the app, as MusicBrainz will see them. */
  app: string
  /** Other sites that may ask, besides the one this is served from. */
  origins: string[]
}

export const PUBLIC_MUSICBRAINZ = 'https://musicbrainz.org/ws/2'

const DAY = 86_400_000
/** Names hardly ever change. What is not there today may be added next week. */
const KEEP = { found: 90 * DAY, nothing: 14 * DAY }
/** Longer lines than this are not worth standing in: the app comes back later, on its own. */
const MOST_WAITING = 20
const TRIES = 3
const PATIENCE = 15_000

/**
 * The whole backend: it finds recordings in MusicBrainz on behalf of everybody who uses the app, one request per second
 * among all of them, and remembers the answers. A standard handler (Request in, Response out), with nothing of any hosting
 * in it. It does not write down who asked for what.
 */
export function createHandler(
  config: Config,
  cache: Cache,
  { fetch: ask = fetch, clock = realClock }: { fetch?: typeof fetch; clock?: Clock } = {},
): (request: Request) => Promise<Response> {
  const queue = new Queue(1000 / config.rate, MOST_WAITING, clock)
  /** Questions being asked right now: whoever asks the same waits for the same answer. */
  const asking = new Map<string, Promise<string>>()

  /** Asks MusicBrainz and returns the answer, already ours, as text. */
  async function find(q: Question, key: string): Promise<string> {
    if (!config.contact.trim()) throw new Trouble(503, 'needs-setup', 'nobody to write to: set MB_CONTACT', DAY / 1000)
    let response: Response | undefined
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      response = await queue.run(() =>
        ask(`${config.base.replace(/\/+$/, '')}/${addressOf(q)}`, {
          headers: { accept: 'application/json', 'user-agent': `${config.app} ( ${config.contact.trim()} )` },
          signal: AbortSignal.timeout(PATIENCE),
        }).catch((e: unknown) => {
          throw new Trouble(502, 'unreachable', String(e))
        }),
      )
      if (response.status !== 503 && response.status !== 429) break
      // It says this to everybody when it is overloaded, and to us when we go too fast. Either way: stop, all of us.
      queue.pause(Math.min(60, Number(response.headers.get('retry-after')) || 2 ** attempt) * 1000)
      if (attempt === TRIES) throw new Trouble(503, 'busy', 'MusicBrainz asks for a break', queue.wait())
    }
    let answer: Answer
    if (response!.status === 404) answer = { recordings: [] }
    else if (!response!.ok) throw new Trouble(502, 'unreachable', `MusicBrainz answered ${response!.status}`)
    else {
      try {
        answer = { recordings: readRecordings(await response!.json()) }
      } catch (e) {
        throw new Trouble(502, 'unreachable', String(e))
      }
    }
    const body = JSON.stringify(answer)
    await cache.put(key, { body, until: clock.now() + (answer.recordings.length ? KEEP.found : KEEP.nothing) })
    return body
  }

  async function answer(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname !== '/api/recordings') throw new Trouble(404, 'not-found', 'there is nothing here')
    if (request.method !== 'GET') throw new Trouble(405, 'bad-request', 'only GET')
    const q = readQuestion(url.searchParams)
    const key = JSON.stringify(q)
    const kept = await cache.get(key)
    if (kept && kept.until > clock.now()) return reply(200, kept.body)
    let work = asking.get(key)
    if (!work) {
      work = find(q, key).finally(() => asking.delete(key))
      asking.set(key, work)
    }
    return reply(200, await work)
  }

  return async (request) => {
    // Other people's pages do not get to spend our turn in the line.
    const origin = request.headers.get('origin')
    const ours = !origin || origin === new URL(request.url).origin || config.origins.includes(origin)
    const response = ours ? await answer(request).catch(refuse) : refuse(new Trouble(403, 'bad-request', 'not from there'))
    response.headers.append('vary', 'Origin')
    if (origin && ours) response.headers.set('access-control-allow-origin', origin)
    return response
  }
}

class Trouble extends Error {
  readonly status: number
  readonly error: Refusal['error']
  readonly retryAfter: number | undefined

  constructor(status: number, error: Refusal['error'], detail: string, retryAfter?: number) {
    super(detail)
    this.status = status
    this.error = error
    this.retryAfter = retryAfter
  }
}

/** Normalised, so that the same question written in two ways is kept once. */
function readQuestion(p: URLSearchParams): Question {
  const isrc = p.get('isrc')
  if (isrc !== null) {
    const code = isrc.replace(/[^a-z0-9]/gi, '').toUpperCase()
    if (!/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(code)) throw new Trouble(400, 'bad-request', 'that is not an ISRC')
    return { by: 'isrc', isrc: code }
  }
  const mbid = p.get('mbid')
  if (mbid !== null) {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(mbid)) throw new Trouble(400, 'bad-request', 'that is not a MusicBrainz id')
    return { by: 'mbid', mbid: mbid.toLowerCase() }
  }
  const tidy = (name: string) => (p.get(name) ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()
  const [title, artist] = [tidy('title'), tidy('artist')]
  if (!title || title.length > 200 || artist.length > 200) throw new Trouble(400, 'bad-request', 'it takes an isrc, an mbid or a title')
  return { by: 'names', title, artist }
}

function refuse(e: unknown): Response {
  if (e instanceof Full) return refuse(new Trouble(503, 'busy', e.message, e.seconds))
  // The question is not in the log on purpose: only that something of ours failed.
  if (!(e instanceof Trouble)) console.error(e)
  const t = e instanceof Trouble ? e : new Trouble(500, 'unreachable', 'something failed here')
  return reply(t.status, JSON.stringify({ error: t.error, detail: t.message } satisfies Refusal), t.retryAfter)
}

/** The browser may keep a good answer for a day; an error, never. */
const reply = (status: number, body: string, retryAfter?: number) =>
  new Response(body, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': status === 200 ? 'private, max-age=86400' : 'no-store',
      ...(retryAfter !== undefined && { 'retry-after': String(retryAfter) }),
    },
  })
