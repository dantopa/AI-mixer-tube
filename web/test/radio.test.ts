import { afterEach, describe, expect, it } from 'vitest'
import type { Tune } from '../src/app/library.ts'
import type { SongSpec } from './fixtures/band.ts'
import { Venue } from './fixtures/venue.ts'

/** A minute of music each. */
const SHORT: SongSpec['arrangement'] = [
  ['verse', 8],
  ['chorus', 8],
  ['outro', 8],
]
/** A few records played under many names: playing them takes time. */
const RECORDS: SongSpec[] = [
  { bpm: 92, seed: 3, arrangement: SHORT },
  { bpm: 95, seed: 9, root: 5, arrangement: SHORT },
  { bpm: 98, seed: 5, root: 7, arrangement: SHORT },
]

let venue: Venue
afterEach(() => venue.close())

const ids = (songs: readonly Tune[]) => songs.map((s) => s.id)
const set = () => ids(venue.booth.songs.value)

/** Songs on the shelf, "<name>1" to "<name>[count]", and nobody has asked for them yet. */
const shelve = (name: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => venue.song(`${name}${i + 1}`, RECORDS[i % RECORDS.length]).id)

/** One song of the person's, and a source that knows what goes after it. */
async function tuneIn(options: Parameters<typeof Venue.open>[0] = {}) {
  venue = await Venue.open(options)
  const { booth } = venue
  booth.taste.value = { stay: 30 }
  const likes = shelve('like', 12)
  venue.shelf.radio = () => likes
  venue.place('radio', { similar: true })
  booth.add([venue.song('mine', RECORDS[0])])
  await venue.until(() => booth.analysisOf('mine') !== null, 10)
}

describe('the radio', () => {
  it('waits for the music to start, and then it does not let it stop', async () => {
    await tuneIn()
    const { booth } = venue
    await venue.run(3)
    expect(set()).toEqual(['mine'])
    await booth.play()
    await venue.run(1)
    expect(new Set(set())).toEqual(new Set(['mine', 'like1', 'like2', 'like3']))
    const quiet: number[] = []
    await venue.run(140, () => venue.sounding || quiet.push(venue.now))
    expect(quiet).toEqual([])
    expect(booth.dry).toBe(0)
    expect(booth.playing.value).toBe(true)
    // Several songs later there are still three to come, and no song has come twice.
    expect(booth.leadingIndex.value).toBeGreaterThanOrEqual(3)
    expect(set().length - 1 - set().indexOf(booth.leading.value!)).toBe(3)
    expect(new Set(set()).size).toBe(set().length)
    expect(booth.fillers.value).toEqual(new Set(set().filter((id) => id !== 'mine')))
    // It was asked once: the answer had songs for a while.
    expect(venue.shelf.tuned).toEqual(['mine'])
  }, 60_000)

  it('does nothing when it is off, or when nobody knows what goes with what', async () => {
    await tuneIn()
    const { booth } = venue
    booth.radio.on.value = false
    await booth.play()
    await venue.run(2)
    expect(set()).toEqual(['mine'])
    venue.shelf.places[0].enabled = false
    venue.shelf.changed()
    booth.radio.on.value = true
    await venue.run(1)
    expect(booth.radio.able.value).toBe(false)
    expect(venue.shelf.tuned).toEqual([])
    venue.shelf.places[0].enabled = true
    venue.shelf.changed()
    await venue.run(1)
    expect(set()).toHaveLength(4)
  })

  it('lets what the person chooses go first, and follows them', async () => {
    await tuneIn()
    const { booth, shelf } = venue
    await booth.play()
    await venue.until(() => booth.plan.value?.songs.length === 4, 20)
    const other = shelve('other', 6)
    shelf.radio = (id) => (id === 'mine' ? [] : other)
    booth.add([venue.song('new', RECORDS[2])])
    await venue.until(() => booth.analysisOf('new') !== null, 10)
    await venue.run(0.5)
    expect(set().slice(0, 2)).toEqual(['mine', 'new'])
    expect(booth.fillers.value.has('new')).toBe(false)
    // When it needs more, it asks about the new one.
    await venue.until(() => set().some((id) => id.startsWith('other')), 90)
    expect(shelf.tuned).toEqual(['mine', 'new'])
  })

  it('keeps the order of the person, too, when they make one by hand', async () => {
    await tuneIn()
    const { booth } = venue
    await booth.play()
    await venue.until(() => booth.plan.value?.songs.length === 4, 20)
    // What they touch is theirs.
    const [, , , last] = set()
    booth.move(last, 1)
    expect(booth.fillers.value.has(last)).toBe(false)
    const [, , third, fourth] = set()
    booth.add([venue.song('new', RECORDS[2])])
    expect(set()).toEqual(['mine', last, 'new', third, fourth])
  })

  it('takes away what cannot be mixed without a word, and never brings back what the person took out', async () => {
    await tuneIn()
    const { booth, shelf } = venue
    venue.song('talk', { ...RECORDS[0], seed: 77 }, 'no-beat')
    shelf.radio = () => ['talk', 'like1', 'like2', 'like3', 'like4']
    await booth.play()
    await venue.until(() => booth.plan.value?.songs.length === 4, 30)
    expect(new Set(set())).toEqual(new Set(['mine', 'like1', 'like2', 'like3']))
    expect(booth.notice.value).toBeNull()
    const gone = set()[3]
    booth.remove(gone)
    await venue.run(3)
    expect(set()).toHaveLength(4)
    expect(set()).toContain('like4')
    expect(set()).not.toContain(gone)
  })

  it('only keeps songs that can be danced into from the one the person chose, and takes what there is if none can', async () => {
    await tuneIn()
    const { booth, shelf } = venue
    booth.taste.value = { stay: Infinity }
    for (let i = 1; i <= 4; i++) venue.song(`far${i}`, { bpm: 124, seed: i, style: 'house', arrangement: SHORT })
    shelf.radio = () => ['far1', 'like1', 'far2', 'far3', 'like2', 'far4', 'like3']
    await booth.play()
    await venue.until(() => booth.plan.value?.songs.length === 4, 30)
    expect(new Set(set())).toEqual(new Set(['mine', 'like1', 'like2', 'like3']))
    expect(booth.plan.value!.transitions.every((t) => t.beats > 0)).toBe(true)
    expect(booth.notice.value).toBeNull()
  })

  it('always has something to mix into, even if nothing it brings goes with the song and each one takes a while', async () => {
    await tuneIn({ earTakes: 9 })
    const { booth, shelf } = venue
    booth.taste.value = { stay: Infinity }
    // Near enough to be mixed, too far to be a good choice: until there is one that is.
    for (let i = 1; i <= 7; i++) venue.song(`soso${i}`, { bpm: 101.5 + i / 10, seed: i, arrangement: SHORT })
    shelf.radio = () => ['soso1', 'soso2', 'soso3', 'like1', 'soso4', 'like4', 'soso5', 'like7']
    await booth.play()
    await venue.until(() => booth.plan.value?.songs.length === 2, 30)
    // From the first one it has heard, there is a mix waiting; and it is never left without one.
    let alone = 0
    await venue.run(20, () => (booth.plan.value!.songs.length < 2 || booth.plan.value!.transitions[0].beats === 0) && alone++)
    expect(alone).toBe(0)
    await venue.until(() => set().filter((id) => id.startsWith('like')).length === 3 && booth.plan.value?.songs.length === 4, 60)
    expect(booth.dry).toBe(0)
  })

  it('says it once when nothing works, tries now and then, and goes on as soon as it can', async () => {
    await tuneIn()
    const { booth, shelf } = venue
    const works = shelf.radio
    shelf.radio = () => {
      throw new Error('YouTube Music: está apagado.')
    }
    const said: (string | null)[] = []
    booth.notice.subscribe((n) => n && said.push(n))
    await booth.play()
    await venue.run(50)
    expect(said).toEqual(['YouTube Music: está apagado.'])
    // At once, twenty seconds later, and forty after that.
    expect(shelf.tuned.length).toBe(2)
    expect(set()).toEqual(['mine'])
    shelf.radio = works
    await venue.run(14)
    expect(set().length).toBeGreaterThan(3)
  })

  it('tries again as soon as the person comes back from somewhere else, where they may have fixed it', async () => {
    await tuneIn()
    const { booth, shelf } = venue
    const works = shelf.radio
    shelf.radio = () => {
      throw new Error('está apagado')
    }
    await booth.play()
    await venue.run(30)
    venue.hide(true)
    shelf.radio = works
    await venue.run(2)
    expect(set()).toEqual(['mine'])
    venue.hide(false)
    await venue.run(2)
    expect(set().length).toBeGreaterThan(3)
  })

  it('does not go through every song there is when it is the files that cannot be had', async () => {
    await tuneIn()
    const { booth, shelf } = venue
    for (let i = 1; i <= 12; i++) shelf.files.set(`like${i}`, null)
    await booth.play()
    await venue.run(15)
    // Two in a row, and the two that were already on their way.
    expect(shelf.asked.filter((id) => id.startsWith('like')).length).toBeLessThanOrEqual(4)
    expect(set()).toEqual(['mine'])
  })

  it('asks about its own songs when it runs out of others', async () => {
    await tuneIn()
    const { booth, shelf } = venue
    shelf.radio = (id) => (id === 'mine' ? ['like1', 'like2'] : id === 'like2' ? ['like1', 'like3', 'like4'] : [])
    await booth.play()
    await venue.run(3)
    expect(new Set(set())).toEqual(new Set(['mine', 'like1', 'like2', 'like3']))
  })

  it('brings a handful for a song of the person, and they are as theirs as any other', async () => {
    await tuneIn()
    const { booth } = venue
    const more = booth.radio.more('mine', 5)
    await venue.run(0.1)
    expect(await more).toBe(5)
    expect(set()).toHaveLength(6)
    expect(booth.fillers.value.size).toBe(0)
  })

  it('leaves for another day only what has not played', async () => {
    await tuneIn()
    const { booth } = venue
    await booth.play()
    await venue.until(() => booth.leadingIndex.value === 3, 120)
    await venue.run(1)
    const songs = set()
    expect(venue.written('desk', 'set')).toMatchObject({ tunes: ['mine', ...songs.slice(3)], radio: true })
  })
})

describe('a long list', () => {
  it('is brought little by little, as it is needed', async () => {
    venue = await Venue.open({ handheld: true })
    const { booth, shelf } = venue
    booth.taste.value = { stay: 30 }
    booth.add(shelve('song', 30).map((id) => shelf.tunes.get(id)!))
    await venue.run(30)
    expect(new Set(shelf.asked).size).toBe(8)
    expect(booth.plan.value!.songs).toHaveLength(8)
    await booth.play()
    await venue.until(() => booth.leadingIndex.value === 2, 90)
    await venue.run(5)
    const ready = booth.songs.value.filter((s) => booth.analysisOf(s.id)).length
    expect(ready - booth.settled.value).toBeGreaterThanOrEqual(7)
    expect(ready).toBeLessThan(13)
    expect(booth.dry).toBe(0)
  })

  it('is listened to whole when it is all on this device: knowing every song, the order comes out better', async () => {
    venue = await Venue.open({ handheld: true })
    const { booth, shelf } = venue
    venue.place('shelf', { here: true })
    booth.add(shelve('song', 12).map((id) => shelf.tunes.get(id)!))
    await venue.run(20)
    expect(booth.plan.value!.songs).toHaveLength(12)
  })
})
