import { vi } from 'vitest'
import type { Booth } from '../../src/app/booth.ts'
import type { DeckAudio, DeckRequest, Library, Source, Tune } from '../../src/app/library.ts'
import { sketch, type Analysis } from '../../src/core/analysis/analyze.ts'
import { SAMPLE_RATE } from '../../src/core/audio.ts'
import { playingIndex, sourceTime } from '../../src/core/mix/director.ts'
import type { FromDj, ToDj } from '../../src/platform/workers/dj.protocol.ts'
import type { FromEar, ToEar } from '../../src/platform/workers/ear.protocol.ts'
import type { ToTape } from '../../src/platform/workers/tape.protocol.ts'
import { playSong, type Song, type SongSpec } from './band.ts'
import { analysisOf } from './known.ts'

/**
 * A night at the club: the real booth, the real DJ thread and the real speaker, talking through real message ports. Only
 * what surrounds them is a stand-in (the browser, the library, and the ear, which knows the songs beforehand), and the
 * clock is ours: a minute of music goes by in a second or two, always in the same way.
 */
export class Venue {
  readonly booth: Booth
  readonly shelf: Shelf
  /** Seconds since the doors opened. */
  now = 0
  /** Everything the page and the DJ have told each other, sound apart. */
  readonly toDj: ToDj[] = []
  readonly fromDj: FromDj[] = []
  /** What came out of the speaker (left), while [taping]. */
  tape: Float32Array[] = []
  taping = false

  private constructor(booth: Booth, shelf: Shelf) {
    this.booth = booth
    this.shelf = shelf
  }

  static async open({ earTakes = 1, latency = 0.03, handheld = false } = {}): Promise<Venue> {
    world.reset(earTakes, latency, handheld)
    const { Booth } = await import('../../src/app/booth.ts')
    const shelf = new Shelf()
    const venue = new Venue(new Booth(shelf as unknown as Library), shelf)
    world.venue = venue
    await world.djIsIn
    await settle()
    return venue
  }

  /** Puts a song on the shelf; it still has to be added to the set. */
  song(id: string, spec: SongSpec, heard: 'well' | 'no-beat' = 'well'): Tune {
    this.shelf.record(id, spec, heard)
    this.shelf.files.set(id, id)
    const tune: Tune = { id, title: id, artist: '', offers: [{ source: 'shelf', name: 'El estante', available: true, mixable: true }] }
    this.shelf.tunes.set(id, tune)
    return tune
  }

  /** Another source that can be searched, asked for songs like one, or whatever it says in [can]. */
  place(id: string, can: Partial<Source> = {}): void {
    const plain = {
      blurb: '',
      state: 'ready',
      enabled: true,
      here: false,
      connects: false,
      picks: false,
      scans: false,
      plugin: false,
    } as const
    this.shelf.places.push({ id, name: id, ...plain, searches: false, links: false, similar: false, mixes: true, ...can })
    this.shelf.changed()
  }

  /** What would be there if the page were opened again. */
  written(drawer: string, key: string): unknown {
    return world.drawers.get(`${drawer}/${key}`)
  }

  /** Whether the ear's thread exists: it is what takes the most memory. */
  get earIsIn(): boolean {
    return world.ears > 0
  }

  set earTakes(seconds: number) {
    world.earTakes = seconds
  }

  /** Lets time go by. [watch] is called about 40 times per second. */
  async run(seconds: number, watch?: () => void): Promise<void> {
    const until = this.now + seconds
    while (this.now < until - 1e-9) {
      const blocks = 8
      const [left, right] = [new Float32Array(blocks * 128), new Float32Array(blocks * 128)]
      for (let i = 0; i < blocks; i++) {
        world.globals.currentTime = this.now + (i * 128) / SAMPLE_RATE
        world.speaker?.process([], [[left.subarray(i * 128, (i + 1) * 128), right.subarray(i * 128, (i + 1) * 128)]])
      }
      if (this.taping) this.tape.push(left)
      this.now += (blocks * 128) / SAMPLE_RATE
      vi.advanceTimersByTime((blocks * 128_000) / SAMPLE_RATE)
      world.earWorks(this.now)
      await settle()
      watch?.()
    }
  }

  /** Runs until [ready], for so many seconds at the most; tells how many it took, or null. */
  async until(ready: () => boolean, most: number): Promise<number | null> {
    const since = this.now
    while (!ready()) {
      if (this.now - since > most) return null
      await this.run(0.02)
    }
    return this.now - since
  }

  /** Whether sound is coming out. */
  get sounding(): boolean {
    const s = world.speaker
    return s !== null && s.on && s.queue.length > 0
  }

  /** The song that leads in the sound itself (not on the page), and its second. */
  get playing(): { song: string; second: number } | null {
    const head = world.speaker?.queue[0]
    const { set } = this.booth
    const plan = this.booth.plan.value
    if (!head || !set.value || !plan) return null
    const at = head.frame + world.speaker!.offset
    const i = playingIndex(set.value, at)
    return { song: plan.songs[i], second: sourceTime(set.value, i, at) }
  }

  /** Seconds of the set at which the change into [id] starts. */
  entersAt(id: string): number {
    const plan = this.booth.plan.value!
    return plan.spans[plan.songs.indexOf(id)].enters / SAMPLE_RATE
  }

  /** The loudest sample since the last time this was asked. */
  loudest(): number {
    const top = this.tape.reduce((m, x) => x.reduce((n, v) => Math.max(n, Math.abs(v)), m), 0)
    this.tape = []
    return top
  }

  /** The phone is locked, or the tab goes to the background; and back. */
  hide(hidden: boolean): void {
    world.document.hidden = hidden
    world.fire('visibilitychange')
  }

  close(): void {
    world.close()
  }
}

/** The library: songs that exist, and files that may stop existing. */
export class Shelf {
  readonly tunes = new Map<string, Tune>()
  /** The recording behind each song right now; null when it cannot be had. */
  readonly files = new Map<string, string | null>()
  readonly recordings = new Map<string, { song: Song; analysis: Analysis | 'no-beat' }>()
  places: Source[] = []
  readonly asked: string[] = []
  /** Seconds it takes to bring a file. */
  takes = 0.05
  /** Songs that go with another, the closest first. It may throw. */
  radio: (id: string) => string[] = () => []
  /** Songs the radio has been asked about. */
  readonly tuned: string[] = []
  private readonly listeners = new Set<() => void>()

  record(audio: string, spec: SongSpec, heard: 'well' | 'no-beat' = 'well'): void {
    const song = remember(spec)
    this.recordings.set(audio, {
      song,
      analysis: heard === 'no-beat' ? 'no-beat' : { ...known(song), wave: new Uint8Array(900).fill(120) },
    })
  }

  sources = () => this.places
  onChange(f: () => void) {
    this.listeners.add(f)
    return () => this.listeners.delete(f)
  }
  changed() {
    for (const f of this.listeners) f()
  }
  tune = (id: string) => this.tunes.get(id)
  async similar(id: string, except: string[]): Promise<Tune[]> {
    this.tuned.push(id)
    return this.radio(id).flatMap((x) => (except.includes(x) ? [] : (this.tunes.get(x) ?? [])))
  }
  heard() {}
  keep() {}
  connect: (source: string) => Promise<void> = async () => {}

  async openForDeck(id: string, { audio, signal }: DeckRequest): Promise<DeckAudio> {
    this.asked.push(id)
    await new Promise((resolve) => setTimeout(resolve, this.takes * 1000))
    signal.throwIfAborted()
    const now = this.files.get(id)
    if (!now || (audio && audio !== now)) throw new Error('It cannot be had')
    return { audio: now, source: 'shelf' } as DeckAudio
  }

  /** The bytes of a file are its name: the decoder knows what to do. */
  unseal = ({ audio }: DeckAudio): ArrayBuffer => new TextEncoder().encode(audio).buffer
}

// Rendering a song takes a while, and the tests like the same ones.
const songs = new Map<string, Song>()
const analyses = new Map<Song, Analysis>()
const remember = (spec: SongSpec): Song => {
  const key = JSON.stringify(spec)
  if (!songs.has(key)) songs.set(key, playSong(spec))
  return songs.get(key)!
}
const known = (song: Song): Analysis => {
  if (!analyses.has(song)) analyses.set(song, analysisOf(song))
  return analyses.get(song)!
}

/** Several turns of the real event loop: messages between threads take a few. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

interface RealSpeaker {
  on: boolean
  offset: number
  queue: { frame: number }[]
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

/** Everything the browser would have put there. */
const world = {
  venue: null as Venue | null,
  earTakes: 1,
  latency: 0.03,
  speaker: null as RealSpeaker | null,
  djIsIn: Promise.resolve() as Promise<unknown>,
  document: { hidden: false, addEventListener: (type: string, f: () => void) => world.listeners.push({ type, f }) },
  listeners: [] as { type: string; f: () => void }[],
  ports: [] as MessagePort[],
  drawers: new Map<string, unknown>(),
  jobs: [] as { job: number; at: number; tell: () => void }[],
  ears: 0,
  Speaker: null as (new () => RealSpeaker) | null,
  portForSpeaker: null as MessagePort | null,
  globals: globalThis as unknown as Record<string, unknown>,

  fire(type: string) {
    for (const l of this.listeners) if (l.type === type) l.f()
  },

  /** The ear is done with whatever it had until now. */
  earWorks(now: number) {
    for (const j of this.jobs.filter((x) => x.at <= now)) j.tell()
    this.jobs = this.jobs.filter((x) => x.at > now)
  },

  channel(): MessageChannel {
    const line = new MessageChannel()
    this.ports.push(line.port1, line.port2)
    return line
  },

  close() {
    for (const p of this.ports) p.close()
    this.ports = []
    vi.useRealTimers()
  },

  reset(earTakes: number, latency: number, handheld: boolean) {
    this.close()
    vi.resetModules()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
    Object.assign(this, { earTakes, latency, speaker: null, listeners: [], jobs: [], ears: 0, drawers: new Map() })
    this.document.hidden = false
    const listen = (type: string, f: () => void) => this.listeners.push({ type, f })
    Object.assign(globalThis, {
      sampleRate: SAMPLE_RATE,
      currentTime: 0,
      document: this.document,
      addEventListener: listen,
      matchMedia: () => ({ matches: handheld }),
      indexedDB: { open: () => answered(database) },
      Worker: Thread,
      AudioContext: SoundCard,
      AudioWorkletNode: Plug,
      AudioWorkletProcessor: class {
        port = world.portForSpeaker
      },
      registerProcessor: (_: string, it: new () => RealSpeaker) => (this.Speaker = it),
      OfflineAudioContext: Decoder,
    })
  },
}

/** An IndexedDB request that is answered on the next turn. */
function answered<T>(result: T): { result: T; onsuccess?: () => void } {
  const request: { result: T; onsuccess?: () => void } = { result }
  setImmediate(() => request.onsuccess?.())
  return request
}

const database = {
  transaction: (drawer: string) => ({
    objectStore: () => ({
      get: (key: string) => answered(world.drawers.get(`${drawer}/${key}`)),
      put: (value: unknown, key: string) => answered(void world.drawers.set(`${drawer}/${key}`, structuredClone(value))),
      delete: (key: string) => answered(void world.drawers.delete(`${drawer}/${key}`)),
    }),
  }),
}

class Decoder {
  async decodeAudioData(bytes: ArrayBuffer) {
    const it = world.venue!.shelf.recordings.get(new TextDecoder().decode(bytes))
    if (!it) throw new Error('EncodingError')
    const { left, right } = it.song
    return {
      length: left.length,
      numberOfChannels: 2,
      copyFromChannel: (to: Float32Array, channel: number) => to.set(channel ? right : left),
    }
  }
}

class SoundCard {
  state = 'running'
  outputLatency = world.latency
  baseLatency = 0.01
  destination = {}
  onstatechange: (() => void) | null = null
  audioWorklet = { addModule: () => import('../../src/platform/audio/speaker.worklet.ts') }
  get currentTime() {
    return world.venue!.now
  }
  async resume() {}
  createGain() {
    return { gain: { setTargetAtTime() {} }, connect: (to: unknown) => to }
  }
}

/** Plugs the real worklet to our sound card. */
class Plug {
  readonly port: MessagePort
  constructor() {
    const { port1, port2 } = world.channel()
    world.portForSpeaker = port2
    world.speaker = new world.Speaker!()
    this.port = port1
  }
  connect(to: unknown) {
    return to
  }
}

/** The DJ and the recorder are the real ones, at the other end of a real line. The ear is somebody who already knows the songs. */
class Thread {
  onmessage: ((e: { data: unknown }) => void) | null = null
  onerror: unknown = null
  private readonly line = world.channel()
  private readonly name: string

  constructor(_: URL, { name }: { name: string }) {
    this.name = name
    this.line.port1.onmessage = ({ data }) => this.onmessage?.({ data })
    if (name === 'dj') world.djIsIn = this.start(() => import('../../src/platform/workers/dj.worker.ts'))
    else if (name === 'tape') void this.start(() => import('../../src/platform/workers/tape.worker.ts'))
    else world.ears++
  }

  postMessage(m: ToDj | ToEar | ToTape, transfer: Transferable[] = []) {
    if (this.name === 'ear') return this.listen(m as ToEar)
    if (this.name === 'dj' && m.type !== 'sound' && m.type !== 'speaker') world.venue?.toDj.push(m as ToDj)
    this.line.port1.postMessage(m, transfer as MessagePort[])
  }

  terminate() {
    this.onmessage = null
    if (this.name === 'ear') world.ears--
  }

  private async start(code: () => Promise<unknown>) {
    const { port2 } = this.line
    const early: MessageEvent[] = []
    const self = {
      onmessage: null as ((e: MessageEvent) => void) | null,
      postMessage: (m: FromDj, transfer: Transferable[] = []) => {
        if (this.name === 'dj') world.venue?.fromDj.push(m)
        port2.postMessage(m, transfer as MessagePort[])
      },
    }
    port2.onmessage = (e) => (self.onmessage ? self.onmessage(e) : early.push(e))
    Object.assign(globalThis, { self })
    await code()
    for (const e of early) self.onmessage!(e)
  }

  private listen(m: ToEar) {
    const tell = (data: FromEar) => this.line.port2.postMessage(data)
    if (m.type === 'cancel') return void (world.jobs = world.jobs.filter((j) => j.job !== m.job))
    const { job, left, right } = m
    const same = (x: Float32Array) => x.length === left.length && [60_000, 90_001, 200_002].every((i) => x[i] === left[i])
    const it = [...world.venue!.shelf.recordings.values()].find((r) => same(r.song.left))!
    tell({ type: 'sketch', job, analysis: sketch({ left, right }) })
    const last = Math.max(world.venue!.now, ...world.jobs.map((j) => j.at))
    world.jobs.push({
      job,
      at: last + world.earTakes,
      tell: () =>
        tell(
          it.analysis === 'no-beat'
            ? { type: 'failed', job, reason: 'no-beat', message: '' }
            : { type: 'heard', job, analysis: it.analysis },
        ),
    })
  }
}
