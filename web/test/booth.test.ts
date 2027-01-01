import { afterEach, describe, expect, it } from 'vitest'
import { SAMPLE_RATE } from '../src/core/audio.ts'
import type { SongSpec } from './fixtures/band.ts'
import { Venue } from './fixtures/venue.ts'

const SHORT: SongSpec['arrangement'] = [
  ['verse', 8],
  ['chorus', 8],
  ['outro', 8],
]
const FULL: SongSpec['arrangement'] = [
  ['verse', 16],
  ['chorus', 16],
  ['outro', 8],
]

let venue: Venue
afterEach(() => venue.close())

/** Three songs that go well together, on the desk and heard, in this order. */
async function threeSongs(arrangement = FULL) {
  const { booth } = venue
  booth.autoOrder.value = false
  booth.taste.value = { stay: 60 }
  booth.add([
    venue.song('a', { bpm: 92, seed: 3, arrangement }),
    venue.song('b', { bpm: 95, seed: 9, root: 5, arrangement }),
    venue.song('c', { bpm: 98, seed: 5, root: 7, arrangement }),
  ])
  await venue.until(() => booth.plan.value?.songs.length === 3, 20)
}

describe('the end of a set', () => {
  it('stops by itself, and the next play starts over, every time', async () => {
    venue = await Venue.open({ latency: 0.02 })
    const { booth } = venue
    booth.add([
      venue.song('a', { bpm: 92, seed: 3, arrangement: SHORT }),
      venue.song('b', { bpm: 95, seed: 9, root: 5, arrangement: SHORT }),
    ])
    await venue.run(4)
    venue.taping = true
    await booth.play()
    const { length } = booth.plan.value!
    // Every way the end can fall between two looks of the page at the clock.
    for (let i = 0; i < 12; i++) {
      booth.seek(length - (0.8 + 0.0437 * i) * SAMPLE_RATE)
      await venue.run(2.4)
      expect(booth.playing.value).toBe(false)
      expect(booth.heard()).toBeGreaterThanOrEqual(length)
      await booth.play()
      await venue.run(0.3)
      venue.loudest()
      await venue.run(1)
      expect(booth.playing.value).toBe(true)
      expect(booth.heard() / SAMPLE_RATE).toBeLessThan(1.6)
      expect(venue.loudest()).toBeGreaterThan(0.05)
    }
    expect(booth.dry).toBe(0)
  })

  it('does not stand in the way of listening to a change', async () => {
    venue = await Venue.open()
    await threeSongs(SHORT)
    const { booth } = venue
    await booth.play()
    booth.seek(booth.plan.value!.length - SAMPLE_RATE)
    await venue.run(2)
    expect(booth.playing.value).toBe(false)
    // As the sheet of a change does it: go there, and play.
    booth.hearChange(booth.changes.value[0], 4)
    void booth.play()
    await venue.run(1)
    expect(booth.heard() / SAMPLE_RATE).toBeCloseTo(venue.entersAt('b') - 3, 0)
    // And with another idea for it, too.
    booth.seek(booth.plan.value!.length - SAMPLE_RATE)
    await venue.run(2)
    const [idea] = await Promise.all([booth.others('a', 'b'), venue.run(0.1)])
    booth.wish('a', 'b', { fixed: idea[0] }, 4)
    void booth.play()
    await venue.run(1)
    expect(booth.heard() / SAMPLE_RATE).toBeCloseTo(venue.entersAt('b') - 3, 0)
  })
})

describe('a song that lets you down', () => {
  it('keeps its place once it has played, so that the music does not move', async () => {
    venue = await Venue.open()
    await threeSongs()
    const { booth, shelf } = venue
    await booth.play()
    booth.jumpTo('b')
    await venue.run(5)
    const before = venue.playing!
    expect(before.song).toBe('b')
    // The sheet of a change already heard asks for both songs, and the first one is gone.
    shelf.files.set('a', null)
    booth.hold(['a', 'b'])
    await venue.run(2)
    expect(booth.hearing.value.get('a')).toMatchObject({ state: 'failed', stays: true })
    expect(venue.playing!.song).toBe('b')
    expect(venue.playing!.second).toBeCloseTo(before.second + 2, 1)
    expect(booth.plan.value!.songs).toEqual(['a', 'b', 'c'])
    // Its drawing is still there, too.
    expect(booth.set.value).not.toBeNull()
    expect(booth.waveOf('a')).not.toBeNull()
  })

  it('is skipped when the music goes back to it, and the next one starts from its beginning', async () => {
    venue = await Venue.open()
    await threeSongs()
    const { booth, shelf } = venue
    await booth.play()
    booth.jumpTo('c')
    await venue.run(3)
    shelf.files.set('b', null)
    booth.jumpTo('b')
    await venue.run(3)
    expect(booth.plan.value!.songs).toEqual(['a', 'c'])
    expect(venue.playing!.song).toBe('c')
    expect(venue.playing!.second).toBeLessThan(40)
    expect(venue.sounding).toBe(true)
  })

  it('plays to its end when it turns out to have no pulse, and the next one starts clean', async () => {
    venue = await Venue.open({ earTakes: 6 })
    const { booth } = venue
    booth.add([
      venue.song('talk', { bpm: 92, seed: 3, arrangement: SHORT }, 'no-beat'),
      venue.song('b', { bpm: 95, seed: 9, root: 5, arrangement: SHORT }),
    ])
    await venue.run(0.5)
    await booth.play()
    await venue.run(5)
    expect(venue.playing).toMatchObject({ song: 'talk' })
    await venue.run(10)
    expect(booth.hearing.value.get('talk')).toMatchObject({ state: 'failed', why: 'no-beat', stays: true })
    // Not a hole, and not a jump: the same song, ten seconds later.
    expect(booth.dry).toBe(0)
    expect(venue.playing!.song).toBe('talk')
    expect(venue.playing!.second).toBeCloseTo(15, 0)
    expect(booth.plan.value!.songs).toEqual(['talk', 'b'])
    booth.hearChange(booth.changes.value[0], 2)
    await venue.run(4)
    expect(venue.playing).toMatchObject({ song: 'b' })
    expect(venue.playing!.second).toBeLessThan(3)
    expect(booth.dry).toBe(0)
  })

  it('does not keep the next one from starting at once', async () => {
    venue = await Venue.open({ earTakes: 1 })
    const { booth } = venue
    booth.add([venue.song('talk', { bpm: 92, seed: 3, arrangement: SHORT }, 'no-beat')])
    await venue.run(2)
    expect(booth.hearing.value.get('talk')).toMatchObject({ state: 'failed', stays: false })
    venue.earTakes = 25
    booth.add([venue.song('b', { bpm: 95, seed: 9, root: 5, arrangement: SHORT })])
    await booth.play()
    expect(await venue.until(() => venue.sounding, 30)).toBeLessThan(1)
  })
})

describe('a file that is not the one that was heard', () => {
  const later: SongSpec = { bpm: 95, seed: 9, root: 5, arrangement: FULL, lead: 3.25 }

  it('is heard again before it is mixed', async () => {
    venue = await Venue.open()
    await threeSongs()
    const { booth, shelf } = venue
    await booth.play()
    // The same song, three seconds later in its file: with the old beats it would be mixed three seconds off.
    shelf.record('c, other file', later)
    shelf.files.set('c', 'c, other file')
    venue.earTakes = 12
    booth.seek((venue.entersAt('c') - 30) * SAMPLE_RATE)
    await venue.run(3)
    expect(booth.hearing.value.get('c')?.state).toBe('listening')
    expect(booth.plan.value!.songs).toEqual(['a', 'b'])
    expect(venue.playing!.song).toBe('b')
    await venue.run(12)
    expect(booth.plan.value!.songs).toEqual(['a', 'b', 'c'])
    expect(booth.analysisOf('c')!.grid.beats[0]).toBeCloseTo(3.25, 1)
    booth.seek((venue.entersAt('c') + 1) * SAMPLE_RATE)
    await venue.run(2)
    expect(venue.sounding).toBe(true)
    expect(booth.dry).toBe(0)
  })

  it('does not get into a recording of the set', async () => {
    venue = await Venue.open()
    await threeSongs()
    const { booth, shelf } = venue
    shelf.record('b, other file', later)
    shelf.files.set('b', 'b, other file')
    const asked = booth.sound('b', new AbortController().signal).then(
      () => 'given',
      () => 'refused',
    )
    await venue.run(0.5)
    expect(await asked).toBe('refused')
  })

  it('is left alone, and said, when the song has already played', async () => {
    venue = await Venue.open()
    await threeSongs()
    const { booth, shelf } = venue
    await booth.play()
    booth.jumpTo('c')
    await venue.run(3)
    const { second } = venue.playing!
    shelf.record('b, other file', later)
    shelf.files.set('b', 'b, other file')
    booth.hold(['b', 'c'])
    await venue.run(2)
    expect(booth.hearing.value.get('b')).toMatchObject({ state: 'failed', why: 'changed', stays: true })
    expect(venue.playing).toMatchObject({ song: 'c' })
    expect(venue.playing!.second).toBeCloseTo(second + 2, 1)
  })
})

describe('the desk', () => {
  it('leaves the ear free when what it was listening to is taken away', async () => {
    for (const how of ['clear', 'remove'] as const) {
      venue = await Venue.open({ earTakes: 25 })
      const { booth } = venue
      booth.add([venue.song('a', { bpm: 92, seed: 3, arrangement: FULL })])
      await venue.run(2)
      if (how === 'clear') await booth.clear()
      else booth.remove('a')
      booth.add([venue.song('b', { bpm: 95, seed: 9, root: 5, arrangement: FULL })])
      await booth.play()
      expect(await venue.until(() => venue.sounding, 30)).toBeLessThan(1)
      expect(await venue.until(() => booth.analysisOf('b') !== null, 40)).toBeLessThan(26)
      if (how === 'clear') venue.close()
    }
  })

  it('lets the ear go when there is nothing left to listen to, and calls it back for more', async () => {
    venue = await Venue.open({ earTakes: 3 })
    const { booth } = venue
    expect(venue.earIsIn).toBe(false)
    booth.add([venue.song('a', { bpm: 92, seed: 3, arrangement: SHORT })])
    await venue.run(1)
    expect(venue.earIsIn).toBe(true)
    await venue.until(() => booth.analysisOf('a') !== null, 10)
    // A little patience: people add songs one after another.
    await venue.run(3)
    expect(venue.earIsIn).toBe(true)
    await venue.run(3)
    expect(venue.earIsIn).toBe(false)
    booth.add([venue.song('b', { bpm: 95, seed: 9, root: 5, arrangement: SHORT })])
    await venue.until(() => booth.analysisOf('b') !== null, 10)
    expect(booth.plan.value!.songs).toHaveLength(2)
  })

  it('forgets what was changed by hand when it is cleared', async () => {
    venue = await Venue.open()
    await threeSongs()
    const { booth } = venue
    const own = booth.plan.value!.transitions[0]
    const [ideas] = await Promise.all([booth.others('a', 'b'), venue.run(0.1)])
    booth.wish('a', 'b', { fixed: ideas[0] })
    await venue.run(0.1)
    expect(booth.plan.value!.transitions[0]).toEqual(ideas[0])
    expect(booth.isMine(0)).toBe(true)
    await booth.clear()
    await venue.run(0.2)
    await threeSongs()
    expect(booth.isMine(0)).toBe(false)
    expect(booth.plan.value!.transitions[0]).toEqual(own)
  })

  it('shows a change hooked on the spot as the person\u2019s, and can take it back', async () => {
    venue = await Venue.open()
    await threeSongs()
    const { booth } = venue
    const own = booth.plan.value!.transitions[0]
    await booth.play()
    await venue.run(5)
    booth.mixNow()
    await venue.run(0.2)
    expect(booth.now.value.nextIn).toBeLessThan(25)
    expect(booth.isMine(0)).toBe(true)
    booth.seek(0)
    await venue.run(0.2)
    booth.wish('a', 'b', null)
    await venue.run(0.2)
    expect(booth.plan.value!.transitions[0]).toEqual(own)
  })

  it('does not let go of a song that is already in the mix, however far ahead that is', async () => {
    venue = await Venue.open()
    await threeSongs()
    const { booth } = venue
    await booth.play()
    // With the phone locked the DJ goes ten seconds ahead.
    venue.hide(true)
    booth.seek((venue.entersAt('b') - 12) * SAMPLE_RATE)
    await venue.run(4)
    venue.hide(false)
    await venue.run(0.5)
    expect(booth.now.value.nextIn).toBeGreaterThan(6)
    expect(booth.canMove('b')).toBe(false)
    expect(booth.canMove('c')).toBe(true)
    booth.remove('b')
    expect(booth.songs.value.map((s) => s.id)).toEqual(['a', 'b', 'c'])
    // Going back undoes it: nothing of b has been mixed yet.
    booth.seek(0)
    await venue.run(0.5)
    expect(booth.canMove('b')).toBe(true)
  })
})

describe('permissions', () => {
  const drive = {
    id: 'drive',
    name: 'Drive',
    blurb: '',
    state: 'expired',
    enabled: true,
    here: false,
    connects: true,
    searches: true,
    links: false,
    similar: false,
    picks: true,
    scans: false,
    mixes: true,
    plugin: false,
  } as const

  it('are not asked for when every song is already here', async () => {
    venue = await Venue.open()
    const { booth, shelf } = venue
    const asked: string[] = []
    shelf.places = [drive]
    shelf.connect = async (id) => void asked.push(id)
    const a = venue.song('a', { bpm: 92, seed: 3, arrangement: SHORT })
    a.offers = [{ source: 'drive', name: 'Drive', available: true, mixable: true }]
    booth.add([a])
    await venue.run(2)
    await booth.play()
    await venue.run(1)
    expect(asked).toEqual([])
    expect(venue.sounding).toBe(true)
  })

  it('are asked for once, without holding the music back', async () => {
    venue = await Venue.open()
    const { booth, shelf } = venue
    const asked: string[] = []
    shelf.places = [drive]
    // Their window is open, and nobody answers.
    shelf.connect = (id) => (asked.push(id), new Promise(() => {}))
    const far = venue.song('far', { bpm: 95, seed: 9, root: 5, arrangement: SHORT })
    far.offers = [{ source: 'drive', name: 'Drive', available: false, mixable: true }]
    shelf.files.set('far', null)
    booth.add([venue.song('a', { bpm: 92, seed: 3, arrangement: SHORT }), far])
    await venue.run(3)
    void booth.play()
    await venue.run(1)
    expect(venue.sounding).toBe(true)
    await booth.pause()
    void booth.play()
    await venue.run(1)
    expect(asked).toEqual(['drive'])
  })

  it('that are refused are told, not thrown', async () => {
    venue = await Venue.open()
    venue.shelf.connect = async () => {
      throw new Error('Drive no respondió')
    }
    await venue.booth.wake('drive')
    expect(venue.booth.notice.value).toBe('Drive no respondió')
  })
})

describe('jumping around', () => {
  it('never shows a place where the music is not', async () => {
    venue = await Venue.open({ latency: 0.15 })
    await threeSongs()
    const { booth } = venue
    await booth.play()
    await venue.run(3)
    for (const [i, second] of [40, 5, 90, 12.5, 60].entries()) {
      booth.seek(second * SAMPLE_RATE)
      let since = 0
      await venue.run(1.5, () => {
        since += 0.0232
        const at = booth.heard() / SAMPLE_RATE
        expect(at, `jump ${i}, ${since.toFixed(2)} s later`).toBeGreaterThanOrEqual(second - 0.2)
        expect(at).toBeLessThan(second + since + 0.1)
      })
    }
    expect(booth.dry).toBe(0)
  })

  it('goes where the DJ says when a change is heard again', async () => {
    venue = await Venue.open()
    await threeSongs()
    const { booth } = venue
    await booth.play()
    booth.jumpTo('c')
    await venue.run(2)
    const was = booth.heard()
    booth.hearChange(booth.changes.value[0], 4)
    await venue.run(1)
    expect(booth.heard() / SAMPLE_RATE).toBeCloseTo(venue.entersAt('b') - 3, 0)
    booth.goBack()
    await venue.run(1)
    expect(Math.abs(booth.heard() - was) / SAMPLE_RATE).toBeLessThan(1.2)
  })

  it('stays on the same music when the songs before it change places', async () => {
    venue = await Venue.open()
    await threeSongs()
    const { booth } = venue
    // Nothing has sounded yet, so everything can still be moved; the needle was left in the middle of c.
    booth.seek((venue.entersAt('c') + 40) * SAMPLE_RATE)
    await venue.run(0.2)
    booth.move('c', 1)
    await venue.run(0.5)
    expect(booth.plan.value!.songs).toEqual(['a', 'c', 'b'])
    expect(booth.now.value.id).toBe('c')
    await booth.play()
    await venue.run(0.5)
    expect(venue.playing!.song).toBe('c')
  })

  it('waits in silence for a song that is late, and goes on from there', async () => {
    venue = await Venue.open()
    await threeSongs()
    const { booth, shelf } = venue
    await booth.play()
    await venue.run(1)
    shelf.takes = 5
    booth.seek((venue.entersAt('c') - 1) * SAMPLE_RATE)
    await venue.run(3)
    expect(booth.waitingFor.value).not.toBeNull()
    expect(venue.sounding).toBe(false)
    const stuck = booth.heard()
    await venue.run(1)
    expect(booth.heard()).toBe(stuck)
    await venue.until(() => venue.sounding, 15)
    expect(Math.abs(booth.heard() - stuck) / SAMPLE_RATE).toBeLessThan(0.1)
    expect(booth.waitingFor.value).toBeNull()
  })
})

describe('recording the set', () => {
  it('writes it whole, a song without a pulse included', async () => {
    venue = await Venue.open()
    const { Tape } = await import('../src/app/tape.ts')
    const { booth } = venue
    const tape = new Tape(booth)
    expect(tape.ready).toBe(false)
    venue.earTakes = 4
    booth.add([
      venue.song('talk', { bpm: 92, seed: 3, arrangement: SHORT }, 'no-beat'),
      venue.song('b', { bpm: 95, seed: 9, root: 5, arrangement: SHORT }),
    ])
    await venue.run(0.5)
    await booth.play()
    // Of a song that is still being listened to there is only a sketch: too soon.
    await venue.run(1)
    expect(tape.ready).toBe(false)
    await venue.run(9)
    expect(booth.plan.value!.songs).toEqual(['talk', 'b'])
    expect(tape.ready).toBe(true)
    tape.start('wav')
    await venue.until(() => tape.state.value.state !== 'recording', 60)
    const done = tape.state.value
    if (done.state !== 'done') throw new Error(JSON.stringify(done))
    expect(done.file.name).toMatch(/\.wav$/)
    // Two channels of 16 bits, up to the end of the last block.
    const frames = (done.file.size - 44) / 4
    expect(frames).toBeGreaterThanOrEqual(booth.plan.value!.length)
    expect(frames).toBeLessThan(booth.plan.value!.length + SAMPLE_RATE)
  })

  it('says which song it could not have again', async () => {
    venue = await Venue.open()
    const { Tape } = await import('../src/app/tape.ts')
    await threeSongs(SHORT)
    const tape = new Tape(venue.booth)
    venue.shelf.files.set('c', null)
    tape.start('wav')
    await venue.until(() => tape.state.value.state !== 'recording', 60)
    expect(tape.state.value).toEqual({ state: 'failed', missing: 'c' })
  })
})
