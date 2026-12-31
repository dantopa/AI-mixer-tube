import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Booth } from '../src/app/booth.ts'
import { Venue } from './fixtures/venue.ts'

/** An <audio> element that writes down what it is told. */
class FakeAudio {
  static made: FakeAudio[] = []
  readonly played: string[] = []
  src = ''
  loop = false
  playing = false
  private readonly listeners = new Map<string, () => void>()
  constructor(src = '') {
    this.src = src
    FakeAudio.made.push(this)
  }
  addEventListener(type: string, f: () => void) {
    this.listeners.set(type, f)
  }
  removeAttribute() {
    this.src = ''
  }
  async play() {
    this.played.push(this.src)
    this.playing = true
  }
  pause() {
    this.playing = false
  }
}

beforeEach(() => {
  FakeAudio.made = []
  let n = 0
  vi.stubGlobal('Audio', FakeAudio)
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:silence-${n++}`)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('listening to one song on its own', () => {
  it('starts the element inside the tap, waits for the song, and tries again after a failure', async () => {
    const { Listener } = await import('../src/app/listener.ts')
    let answers: (() => Promise<{ url: string; release: () => void }>)[] = [
      async () => {
        throw new Error('Audius no respondió')
      },
      async () => ({ url: 'https://songs/one', release: () => {} }),
    ]
    const calls: string[] = []
    const booth = {
      playing: { value: true },
      pause: async () => void calls.push('pause'),
      play: async () => void calls.push('play'),
      library: { openToListen: () => answers.shift()!() },
    }
    const listener = new Listener(booth as unknown as Booth)
    const [audio] = FakeAudio.made

    const first = listener.toggle('one')
    // Before anything has been waited for: this is what an iPhone asks for.
    expect(audio.played).toHaveLength(1)
    expect(audio.played[0]).toMatch(/silence/)
    await first
    expect(listener.now.value).toEqual({ id: 'one', state: 'failed', note: 'Audius no respondió' })
    expect(audio.playing).toBe(false)

    // The next tap on the same song is another try, not a way of clearing the message.
    booth.playing.value = false
    await listener.toggle('one')
    expect(listener.now.value).toMatchObject({ id: 'one', state: 'playing' })
    expect(audio.played.at(-1)).toBe('https://songs/one')
    expect(audio.loop).toBe(false)

    // And one more tap stops it, and gives the music back to the set.
    answers = []
    await listener.toggle('one')
    expect(listener.now.value).toBeNull()
    expect(calls).toEqual(['pause', 'play'])
  })
})

describe('the lock screen', () => {
  it('is told about a song once, and not eight times a second', async () => {
    const venue = await Venue.open()
    const told: string[] = []
    const states: string[] = []
    class Metadata {
      readonly init: { title: string }
      constructor(init: { title: string }) {
        this.init = init
      }
    }
    vi.stubGlobal('MediaMetadata', Metadata)
    vi.stubGlobal('navigator', {
      mediaSession: {
        setActionHandler() {},
        setPositionState() {},
        set metadata(m: Metadata) {
          told.push(m.init.title)
        },
        set playbackState(s: string) {
          states.push(s)
        },
      },
    })
    const { lockScreen } = await import('../src/app/lockScreen.ts')
    const { booth } = venue
    lockScreen(booth, 'icon.png')
    booth.add([
      venue.song('a', {
        bpm: 92,
        seed: 3,
        arrangement: [
          ['verse', 8],
          ['outro', 8],
        ],
      }),
    ])
    await venue.run(3)
    await booth.play()
    await venue.run(8)
    // The set and its analysis arrive in a few steps; after that, nothing.
    const [silence] = FakeAudio.made
    const before = [told.length, states.length, silence.played.length]
    await venue.run(8)
    expect([told.length, states.length, silence.played.length]).toEqual(before)
    expect(told.at(-1)).toBe('a')
    expect(states.at(-1)).toBe('playing')
    venue.close()
  })
})
