import { describe, expect, it } from 'vitest'
import { Samples, type Sampler } from '../../src/sources/connectors/sampler/connector.ts'
import shipped from '../../public/sampler/songs.json' with { type: 'json' }

const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

describe('the samples', () => {
  it('come all at once, with their credit, and are played from where the list says', async () => {
    const samples = (await Samples.open(
      'https://app.example/dj/sampler/songs.json',
      answer({ ...shipped, songs: [{ ...shipped.songs[0], url: 'uno.mp3' }, shipped.songs[1]] }),
    ))!
    const { tracks } = await samples.pick()
    expect(tracks).toHaveLength(2)
    for (const t of tracks) expect(t).toMatchObject({ playable: true, credit: { licence: 'CC BY 4.0' } })
    expect(await samples.getPlayable(tracks[0].id)).toMatchObject({ url: 'https://app.example/dj/sampler/uno.mp3' })
    expect(await samples.getPlayable(tracks[1].id)).toMatchObject({ url: shipped.songs[1].url })
    await expect(samples.getPlayable('otro')).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('are not there when the app was published without them', async () => {
    expect(await Samples.open('https://app.example/sampler/songs.json', answer({}, 404))).toBeNull()
    expect(
      await Samples.open('https://app.example/sampler/songs.json', (async () => Promise.reject(new TypeError('failed'))) as typeof fetch),
    ).toBeNull()
  })

  it('ship with a licence that allows mixing', () => {
    const list: Sampler = shipped
    expect(list.credit.licence).toMatch(/^CC (BY|BY-SA|0)/)
    expect(list.songs.length).toBeGreaterThan(2)
  })
})
