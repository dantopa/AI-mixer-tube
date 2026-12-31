import { describe, expect, it } from 'vitest'
import { artistsAgree, plain, similarity } from '../../src/sources/mapping/names.ts'
import { parseTitle, sameVersion } from '../../src/sources/mapping/versions.ts'

const traits = (title: string, note?: string) => parseTitle(title, note).version.traits.join('+') || 'original'

describe('reading the version out of a title', () => {
  it.each([
    ['Cumbia del visto', 'Cumbia del visto', 'original', ''],
    ['Cumbia del visto (Video Oficial)', 'Cumbia del visto', 'original', ''],
    ['Cumbia del visto (Remastered 2011)', 'Cumbia del visto', 'original', ''],
    ['Cumbia del visto - Original Mix', 'Cumbia del visto', 'original', ''],
    ['CUMBIA DEL VISTO (Live Version)', 'CUMBIA DEL VISTO', 'live', ''],
    ['La bestia pop en vivo', 'La bestia pop', 'live', ''],
    ['Ji ji ji - En vivo en River 2000', 'Ji ji ji', 'live', '2000 river'],
    ['POP DAT (RAZTHA CUMBIA EDIT)', 'POP DAT', 'remix', 'cumbia raztha'],
    ['Hamdi - Skanka (Dabow Cumbia Flip)', 'Hamdi - Skanka', 'remix', 'cumbia dabow'],
    ['Titi me preguntó [Tiësto Extended Remix]', 'Titi me preguntó', 'extended+remix', 'tiesto'],
    ['One More Time (Radio Edit)', 'One More Time', 'radio-edit', ''],
    ['One More Time (Extended Mix)', 'One More Time', 'extended', ''],
    ['One More Time (Club Mix)', 'One More Time', 'extended', ''],
    ['Intergalactic Cumbia (short version)', 'Intergalactic Cumbia', 'radio-edit', ''],
    ['Cumbia sobre el río (rebajada)', 'Cumbia sobre el río', 'tempo', ''],
    ['Bzrp Session (Instrumental)', 'Bzrp Session', 'instrumental', ''],
    ["(I Can't Get No) Satisfaction", "(I Can't Get No) Satisfaction", 'original', ''],
    ['GIPSY WOMAN CUMBIA REMIX !', 'GIPSY WOMAN CUMBIA', 'remix', ''],
    ['Live Forever', 'Live Forever', 'original', ''],
    ['Mix it up', 'Mix it up', 'original', ''],
  ])('%s', (title, song, kind, by) => {
    const p = parseTitle(title)
    expect(p.song).toBe(song)
    expect(p.version.traits.join('+') || 'original').toBe(kind)
    expect(p.version.by).toBe(by)
  })

  it('takes the guests out of the title', () => {
    expect(parseTitle('Alza la mano (con Damas Gratis)')).toMatchObject({ song: 'Alza la mano', guests: ['Damas Gratis'] })
    expect(parseTitle('XQ Me Clavo ft. Nutria (CUMBIA REMIX)')).toMatchObject({
      song: 'XQ Me Clavo',
      guests: ['Nutria'],
      version: { traits: ['remix'], by: 'cumbia' },
    })
  })

  it("reads MusicBrainz's side note as part of the title", () => {
    expect(traits('One More Time', 'radio edit')).toBe('radio-edit')
    expect(traits('One More Time', 'live, 2006-04-29: Coachella')).toBe('live')
    expect(traits('One More Time', 'explicit')).toBe('original')
  })
})

describe('is it the same version?', () => {
  const v = (t: string) => parseTitle(t).version
  it('never takes a remix, a live, a radio edit or an extended for the original, nor for one another', () => {
    const titles = [
      'Song',
      'Song (Raztha Remix)',
      'Song (En vivo)',
      'Song (Radio Edit)',
      'Song (Extended Mix)',
      'Song (Instrumental)',
      'Song (rebajada)',
    ]
    for (const a of titles) for (const b of titles) if (a !== b) expect(`${a} / ${b}: ${sameVersion(v(a), v(b))}`).toBe(`${a} / ${b}: no`)
  })
  it('tells two remixes of the same song apart, and does not guess when one is anonymous', () => {
    expect(sameVersion(v('Song (Raztha Remix)'), v('Song - RAZTHA Remix'))).toBe('yes')
    expect(sameVersion(v('Song (Raztha Remix)'), v('Song (Tiësto Remix)'))).toBe('no')
    expect(sameVersion(v('Song (Raztha Remix)'), v('Song (Remix)'))).toBe('unsure')
    expect(sameVersion(v('Song (Tiësto Remix)'), v('Song (Tiësto Extended Remix)'))).toBe('no')
    expect(sameVersion(v('Song (Live at Luna Park)'), v('Song (Live in Lima)'))).toBe('no')
  })
})

describe('names', () => {
  it('folds accents, case and punctuation, and keeps what has no letters', () => {
    expect(plain('Los Ángeles Azules!')).toBe('los angeles azules')
    expect(plain("Can't Stop")).toBe('cant stop')
    expect(plain('÷')).toBe('÷')
  })
  it('does not take two bands for one because both start with "Los"', () => {
    expect(artistsAgree(['Los Palmeras'], ['Los Mirlos'])).toBe(0)
    expect(artistsAgree(['Damas Gratis'], ['Damas Gratis', 'Viru Kumbieron'])).toBe(1)
    expect(artistsAgree(['Los'], ['Los'])).toBe(1)
  })
  it('measures how close two titles are', () => {
    expect(similarity('muchacha', 'muchacha')).toBe(1)
    expect(similarity('muchacha', 'muchachas')).toBeGreaterThan(0.85)
    expect(similarity('muchacha', 'laura')).toBeLessThan(0.4)
  })
})
