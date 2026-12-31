import { createHash } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * A pretend Subsonic server: the few methods the example plugin uses, with the shapes and error codes of the OpenSubsonic
 * documentation, and as strict as a real one about who asks.
 */
export interface FakeSubsonic {
  url: string
  /** Every address asked for, as it arrived. */
  asked: URL[]
  /** Answer everything with this status from now on; null goes back to normal. */
  broken: number | null
  close(): void
}

export const USER = 'pato'
export const PASSWORD = 'señuelo & anzuelo'

export async function startSubsonic(count: number, audio: Uint8Array = new Uint8Array(4)): Promise<FakeSubsonic> {
  const songs = Array.from({ length: count }, (_, i) => ({
    id: `s${i}`,
    parent: 'a1',
    isDir: false,
    title: `Cumbia ${i}`,
    album: 'Aguas arriba',
    artist: 'Los del Río',
    ...(i === 1 && {
      artists: [
        { id: 'r1', name: 'Los del Río' },
        { id: 'r2', name: 'La Corriente' },
      ],
      displayAlbumArtist: 'Los del Río',
    }),
    year: 1998,
    coverArt: `mf-${i}`,
    size: audio.length,
    contentType: 'audio/wav',
    suffix: ['wav', 'wma'][i === 2 ? 1 : 0],
    duration: 201,
    bitDepth: 16,
    bpm: i === 0 ? 0 : 92,
    musicBrainzId: i === 1 ? '189002e7-3285-4e2e-92a3-7f6c30d407a2' : '',
    isrc: i === 1 ? ['ARF040100001'] : [],
    type: 'music',
    isVideo: false,
  }))

  const server: FakeSubsonic = { url: '', asked: [], broken: null, close: () => (web.closeAllConnections(), web.close()) }
  const web = http.createServer((q, r) => {
    const url = new URL(q.url!, server.url)
    server.asked.push(url)
    r.setHeader('access-control-allow-origin', '*')
    if (server.broken) return r.writeHead(server.broken, { 'retry-after': '7' }).end()
    const p = url.searchParams
    const answer = (body: object, status = 'ok') => {
      if (p.get('f') !== 'json') return r.setHeader('content-type', 'text/xml').end('<subsonic-response/>')
      r.setHeader('content-type', 'application/json')
      r.end(
        JSON.stringify({
          'subsonic-response': { status, version: '1.16.1', type: 'pretend', serverVersion: '1', openSubsonic: true, ...body },
        }),
      )
    }
    const fail = (code: number, message: string) => answer({ error: { code, message } }, 'failed')

    const method = /^\/musica\/rest\/(\w+)$/.exec(url.pathname)?.[1]
    if (!method) return r.writeHead(404).end('<!doctype html>')
    for (const needed of ['u', 't', 's', 'v', 'c']) if (!p.get(needed)) return fail(10, `Missing ${needed}`)
    const token = createHash('md5')
      .update(PASSWORD + p.get('s'))
      .digest('hex')
    if (p.get('u') !== USER || p.get('t') !== token) return fail(40, 'Wrong username or password')

    const song = songs.find((s) => s.id === p.get('id'))
    switch (method) {
      case 'ping':
        return answer({})
      case 'search3': {
        const words = p.get('query')!.replaceAll('"', '').toLowerCase().split(' ').filter(Boolean)
        const found = songs.filter((s) => words.every((w) => `${s.title} ${s.artist} ${s.album}`.toLowerCase().includes(w)))
        const from = Number(p.get('songOffset') ?? 0)
        const page = found.slice(from, from + Number(p.get('songCount') ?? 20))
        return answer({ searchResult3: page.length ? { song: page } : {} })
      }
      case 'getSong':
        return song ? answer({ song }) : fail(70, 'Song not found')
      case 'stream':
        return song
          ? r.setHeader('content-type', p.get('format') === 'raw' ? song.contentType : 'audio/mpeg').end(audio)
          : fail(70, 'Song not found')
      case 'getCoverArt':
        return r
          .setHeader('content-type', 'image/png')
          .end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
      default:
        return r.writeHead(501).end()
    }
  })
  await new Promise<void>((done) => web.listen(0, '127.0.0.1', done))
  // Under a folder, as many people have it.
  server.url = `http://127.0.0.1:${(web.address() as AddressInfo).port}`
  return server
}
