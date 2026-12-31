import { describe, expect, it } from 'vitest'
import type { SourceTrack } from '../../src/sources/contract.ts'
import type { RecordingId } from '../../src/sources/catalogue/model.ts'
import { matchTrack, type KnownRecording } from '../../src/sources/mapping/match.ts'
import { parseTitle } from '../../src/sources/mapping/versions.ts'

const known = (id: string, title: string, artists: string[], durationSec?: number, extra: Partial<KnownRecording> = {}): KnownRecording => {
  const p = parseTitle(title)
  return { id: `rec_${id}` as RecordingId, title: p.song, version: p.version, artists, durationSec, isrcs: [], ...extra }
}
const song = (title: string, artists: string[], durationSec?: number, extra: Partial<SourceTrack> = {}): SourceTrack => ({
  id: 'x',
  title,
  artists,
  durationSec,
  playable: true,
  ...extra,
})

const original = known('original', 'Muchacha triste', ['Los Fantasmas del Caribe'], 236, { isrcs: ['VEA020400001'], mbid: 'mb-original' })
const remix = known('remix', 'Muchacha triste (Raztha Remix)', ['Los Fantasmas del Caribe'], 236, { mbid: 'mb-remix' })

describe('which recording is it', () => {
  it('ties the same song from another source, however it is written', () => {
    expect(matchTrack(song('MUCHACHA TRISTE (Video Oficial)', ['Los fantasmas del caribe'], 237), [original, remix])).toMatchObject({
      kind: 'same',
      recordingId: 'rec_original',
      method: 'names',
    })
    expect(matchTrack(song('Los Fantasmas del Caribe - Muchacha Triste', ['TropicalHits'], 236), [original])).toMatchObject({
      kind: 'same',
      recordingId: 'rec_original',
    })
  })

  it('never takes a remix, a live, a radio edit or an extended for the original', () => {
    for (const other of [
      'Muchacha triste (Raztha Remix)',
      'Muchacha triste (En vivo)',
      'Muchacha triste (Radio Edit)',
      'Muchacha triste (Extended Mix)',
    ]) {
      expect(matchTrack(song(other, ['Los Fantasmas del Caribe'], 236), [original]), other).toEqual({ kind: 'new' })
    }
    expect(matchTrack(song('Muchacha triste', ['Los Fantasmas del Caribe'], 236), [remix])).toEqual({ kind: 'new' })
  })

  it('does not let an identifier drag a remix onto the original: it asks', () => {
    const tagged = song('Muchacha triste (Raztha Remix)', ['Los Fantasmas del Caribe'], 236, { isrc: 'VE-A02-04-00001' })
    expect(matchTrack(tagged, [original])).toMatchObject({
      kind: 'doubt',
      suggestions: [{ recordingId: 'rec_original', method: 'isrc' }],
    })
    const wrongMbid = song('Muchacha triste (En vivo)', ['Los Fantasmas del Caribe'], 236, { mbid: 'mb-original' })
    expect(matchTrack(wrongMbid, [original]).kind).toBe('doubt')
  })

  it('trusts identifiers over spelling', () => {
    expect(matchTrack(song('muchaha triste', ['?'], 236, { isrc: 'vea020400001' }), [original])).toMatchObject({
      kind: 'same',
      method: 'isrc',
    })
    expect(matchTrack(song('track 07', [], undefined, { mbid: 'mb-original' }), [original])).toMatchObject({
      kind: 'same',
      method: 'mbid',
    })
  })

  it('uses what it sounds like when there is nothing else, unless the length says it is another cut', () => {
    expect(matchTrack(song('Pista 3', [], 236), [original], [{ mbid: 'mb-original', score: 0.96 }])).toMatchObject({
      kind: 'same',
      method: 'fingerprint',
    })
    expect(matchTrack(song('Pista 3', [], 236), [original], [{ mbid: 'mb-original', score: 0.7 }]).kind).toBe('doubt')
    expect(matchTrack(song('Pista 3', [], 402), [original], [{ mbid: 'mb-original', score: 0.99 }]).kind).toBe('doubt')
  })

  it('leaves in doubt what it cannot be sure of', () => {
    expect(matchTrack(song('Muchacha triste', ['Los Fantasmas del Caribe']), [original]).kind).toBe('doubt')
    expect(matchTrack(song('Muchacha triste', ['Los Fantasmas del Caribe'], 243), [original]).kind).toBe('doubt')
    expect(matchTrack(song('Muchacha triste (Remix)', ['Los Fantasmas del Caribe'], 236), [remix]).kind).toBe('doubt')
    const twice = known('single', 'Muchacha triste', ['Los Fantasmas del Caribe'], 237)
    expect(matchTrack(song('Muchacha triste', ['Los Fantasmas del Caribe'], 236), [original, twice]).kind).toBe('doubt')
  })

  it('does not mix up songs or artists', () => {
    expect(matchTrack(song('Muchacha triste', ['Los Mirlos'], 236), [original])).toEqual({ kind: 'new' })
    expect(matchTrack(song('Por una lágrima', ['Los Fantasmas del Caribe'], 236), [original])).toEqual({ kind: 'new' })
    expect(matchTrack(song('Muchacha triste', ['Los Fantasmas del Caribe'], 402), [original])).toEqual({ kind: 'new' })
  })
})
