import { describe, expect, it, vi } from 'vitest'
import type { OfficialRecording } from '../../server/api.ts'
import { Fake, settle, song, world } from './fake.ts'

const official = (over: Partial<OfficialRecording> = {}): OfficialRecording => ({
  mbid: 'mb-1',
  title: 'Bombón asesino',
  artists: [{ mbid: 'mb-a', name: 'Los Palmeras' }],
  durationSec: 201,
  isrcs: ['ARF410300123'],
  album: { mbid: 'mb-g', title: 'Un sentimiento', year: 2004 },
  ...over,
})

async function asking(answer: (url: URL) => Response | OfficialRecording[], ...songs: ReturnType<typeof song>[]) {
  const asked: string[] = []
  const fetch = vi.fn(async (url: string) => {
    const u = new URL(url, 'https://app.example')
    asked.push(u.pathname + u.search)
    const a = answer(u)
    return a instanceof Response ? a : Response.json({ recordings: a })
  }) as unknown as typeof globalThis.fetch
  const w = await world([new Fake('a', { songs })], { metadata: '/api', fetch })
  const tunes = await w.library.pick('a')
  await settle(10)
  return { ...w, tunes, asked }
}

describe('official names', () => {
  it('replace the ones typed in a file, and bring the album and its cover', async () => {
    const { library, tunes, asked } = await asking(() => [official()], song('BOMBON ASESINO', 'los palmeras'))
    expect(asked).toEqual(['/api/recordings?artist=los+palmeras&title=BOMBON+ASESINO'])
    expect(library.tune(tunes[0].id)).toMatchObject({
      title: 'Bombón asesino',
      artist: 'Los Palmeras',
      album: 'Un sentimiento',
      cover: 'https://coverartarchive.org/release-group/mb-g/front-500',
    })
  })

  it('are asked for by the best thing there is to ask with', async () => {
    const { asked } = await asking(
      () => [],
      song('Uno', 'A', { mbid: 'mb-9', isrc: 'ARF410300123' }),
      song('Dos', 'B', { isrc: 'AR-F41-03-00124' }),
      song('Tres (Raztha Remix)', 'C'),
    )
    expect(new Set(asked)).toEqual(
      new Set(['/api/recordings?mbid=mb-9', '/api/recordings?isrc=ARF410300124', '/api/recordings?artist=C&title=Tres+%28Raztha+Remix%29']),
    )
  })

  it('of another version, another song or two at once are left alone', async () => {
    for (const answer of [
      [official({ disambiguation: 'live, 2004-11-20: Buenos Aires' })],
      [official({ title: 'Olvídala' })],
      [official({ durationSec: 320 })],
      [official({ isrcs: [] }), official({ mbid: 'mb-2', isrcs: [] })],
      [],
    ]) {
      const { library, tunes } = await asking(() => answer, song('Bombon asesino', 'los palmeras'))
      expect(library.tune(tunes[0].id), JSON.stringify(answer)).toMatchObject({ title: 'Bombon asesino', artist: 'los palmeras' })
    }
  })

  it('are asked for once, not every time somebody looks', async () => {
    const { library, tunes, asked, again } = await asking(() => [], song('Bombón asesino'))
    library.tune(tunes[0].id)
    library.setOrder(['a'])
    library.tune(tunes[0].id)
    const next = await again()
    next.tune(tunes[0].id)
    await settle(10)
    expect(asked).toHaveLength(1)
  })

  it('are no reason for anything to fail or wait, nor to insist with whoever does not answer', async () => {
    for (const answer of [new Response('', { status: 503, headers: { 'retry-after': '1' } }), new Response('', { status: 404 })]) {
      const { library, tunes, asked } = await asking(() => answer.clone(), song('Bombón asesino'), song('Olvídala'), song('Soy sabalero'))
      expect(library.tune(tunes[0].id)).toMatchObject({ title: 'Bombón asesino', offers: [{ available: true }] })
      expect(asked).toHaveLength(1)
    }
  })
})
