import { SAMPLE_RATE } from '../../core/audio.ts'
import { PackedSong } from '../../core/engine/compact.ts'
import { SetRenderer } from '../../core/engine/renderer.ts'
import { HOP, type ReadSource } from '../../core/engine/vocoder.ts'
import { Director, playingIndex, setFrame, sourceTime } from '../../core/mix/director.ts'
import { CHUNK, type FromSpeaker, type ToSpeaker } from '../audio/protocol.ts'
import { giveBack } from '../memory.ts'
import type { FromDj, ToDj } from './dj.protocol.ts'

/**
 * The DJ's thread: it plans the set and mixes it, always a little ahead of the speaker. Neither the page nor the audio
 * thread ever waits for it, and it only holds the sound of the songs around the needle.
 */
const page = self as unknown as {
  postMessage(m: FromDj, transfer?: Transferable[]): void
  onmessage: ((e: MessageEvent<ToDj>) => void) | null
}

/** Ask for a song's sound this long before it is needed: time enough to fetch and decode it on a slow phone. */
const FORESIGHT = 45 * SAMPLE_RATE
/** Milliseconds of thinking, or of anything that can wait, before looking at whether the speaker wants something. */
const PATIENCE = 12
/** Frames of a song packed at a time. */
const SLICE = 4 * SAMPLE_RATE

const director = new Director()
const sounds = new Map<string, ReadSource>()
const asked = new Set<string>()
const renderer = new SetRenderer(director.direction.set.timeline, (id) => sounds.get(id) ?? null)
let speaker: MessagePort | null = null
let take = 0
/** The last jump the page asked for. */
let attended = 0
let queued = 0
/** Seconds of finished sound to keep in front of the speaker: the page says how many. */
let ahead = 2
let waiting: string | null = null
let held: string[] = []
const spare: ArrayBuffer[] = []

const report = (e: unknown) =>
  page.postMessage({ type: 'error', message: e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e) })

page.onmessage = ({ data }) => {
  try {
    handle(data)
  } catch (e) {
    report(e)
  }
}

function handle(m: ToDj): void {
  switch (m.type) {
    case 'speaker':
      speaker = m.port
      speaker.onmessage = ({ data }: MessageEvent<FromSpeaker>) => {
        spare.push(...data.buffers)
        if (data.take === take) queued = data.queued
        fill()
      }
      // There may have been jumps before there was a speaker.
      speaker.postMessage({ type: 'take', take, jump: attended } satisfies ToSpeaker)
      fill()
      break
    case 'learn':
      director.learn(m.id, m.analysis)
      replan()
      break
    case 'forget':
      director.forget(m.id)
      sounds.delete(m.id)
      asked.delete(m.id)
      replan()
      break
    case 'order':
      director.setOrder(m.ids)
      replan()
      break
    case 'taste':
      director.setTaste(m.taste)
      replan()
      break
    case 'wish':
      director.wish(m.from, m.to, m.wish)
      if (m.hear) hearAgain(m.from, m.to, m.hear)
      else replan()
      break
    case 'others': {
      const i = director.direction.songs.findIndex((s, k, all) => s.id === m.from && all[k + 1]?.id === m.to)
      page.postMessage({
        type: 'others',
        from: m.from,
        to: m.to,
        transitions: i < 0 ? [] : director.others(i).map((p) => p.transition),
      })
      break
    }
    case 'mix-now': {
      const decided = director.mixNow(renderer.position)
      if (!decided) break
      page.postMessage({ type: 'wished', ...decided })
      decide()
      break
    }
    case 'sound': {
      const song = new PackedSong(m.left, m.right)
      sounds.set(m.id, song.read)
      asked.delete(m.id)
      fill()
      void pack(song).then(() => giveBack(m.left, m.right))
      break
    }
    case 'no-sound':
      asked.delete(m.id)
      break
    case 'hold':
      held = m.ids
      lookAhead()
      break
    case 'seek':
      attended = m.jump
      jump(m.frame)
      lookAhead()
      fill()
      break
    case 'ahead':
      ahead = m.seconds
      fill()
      break
  }
}

// ---- thinking -----------------------------------------------------------------------------------------------------------

let turn = 0

/**
 * Everything after what has already been mixed is thought again. A long set takes a while on a slow phone: it is done bit
 * by bit, with the speaker served in between, and started over when something else is asked meanwhile.
 */
function replan(): void {
  const mine = ++turn
  const steps = director.rehearse(renderer.position)
  const go = async () => {
    let since = performance.now()
    while (!steps.next().done) {
      if (performance.now() - since < PATIENCE) continue
      await breath()
      if (mine !== turn) return
      since = performance.now()
    }
    decide()
  }
  go().catch(report)
}

/** The plan as it stands from now on. [jumped]: the music has just been taken to this frame. */
function decide(jumped?: number): void {
  turn++
  const before = director.direction
  // What is coming out of the speaker, more or less: behind the needle of the mixing by what is queued.
  const heard = renderer.position - queued * CHUNK
  const lead = playingIndex(before.set, heard)
  const { songs, transitions, facts, set } = director.direct(renderer.position)
  renderer.update(set.timeline)
  if (jumped === undefined && lead >= 0 && heard > 0) {
    // What has been played is history, but a song can still drop out of it, and everything after it moves. The music stays
    // on the same second of the same song; if that song is the one that is gone, it goes on to the one that followed it.
    const now = songs.findIndex((s) => s.id === before.songs[lead].id)
    const to =
      now >= 0 ? setFrame(set, now, sourceTime(before.set, lead, heard)) : lead === 0 ? 0 : (set.spans[lead]?.alone ?? set.timeline.length)
    if (Math.abs(to - heard) > HOP) jump((jumped = to))
  }
  page.postMessage({
    type: 'planned',
    plan: {
      songs: songs.map((s) => s.id),
      spans: set.spans,
      transitions,
      facts,
      clocks: set.clocks.map((c) => c.at),
      length: set.timeline.length,
      jumped,
    },
  })
  lookAhead()
  fill()
}

/** Plays a change again from a little before it. The music goes back first: a change that has started cannot be touched. */
function hearAgain(from: string, to: string, { seconds, jump: number }: { seconds: number; jump: number }): void {
  attended = number
  const find = () => director.direction.songs.findIndex((s, k, all) => s.id === from && all[k + 1]?.id === to)
  const i = find()
  if (i < 0) {
    // They are no longer together: there is nowhere to go, and the page has to know that this is all there will be.
    speaker?.postMessage({ type: 'take', take, jump: attended } satisfies ToSpeaker)
    return replan()
  }
  const { set } = director.direct(director.direction.set.spans[i].alone)
  jump(set.spans[find() + 1].enters - seconds * SAMPLE_RATE)
  decide(renderer.position)
}

function jump(frame: number): void {
  renderer.seek(Math.max(0, frame))
  take++
  queued = 0
  speaker?.postMessage({ type: 'take', take, jump: attended } satisfies ToSpeaker)
}

// ---- the sound of the songs ----------------------------------------------------------------------------------------------

/** Asks for the sounds that will be needed and lets go of the ones that will not. */
function lookAhead(): void {
  // The next song is always at hand: "hook it now" gives no time to fetch it.
  const { songs, set } = director.direction
  const next = songs[playingIndex(set, renderer.position) + 1]
  const soon = [...new Set([...renderer.needed(FORESIGHT), ...(next ? [next.id] : []), ...held])]
  const missing = soon.filter((id) => !sounds.has(id) && !asked.has(id))
  if (missing.length) {
    for (const id of missing) asked.add(id)
    page.postMessage({ type: 'needs', ids: missing })
  }
  for (const id of sounds.keys()) if (!soon.includes(id)) sounds.delete(id)
}

async function pack(song: PackedSong): Promise<void> {
  while (!song.pack(SLICE)) await breath()
}

// ---- mixing --------------------------------------------------------------------------------------------------------------

let sinceLook = 0

function fill(): void {
  if (!speaker) return
  const goal = Math.ceil((ahead * SAMPLE_RATE) / CHUNK)
  const { length } = director.direction.set.timeline
  if (renderer.position >= length) stall(null)
  while (queued < goal && renderer.position < length) {
    // A song still on its way is waited for before touching the decks: started over, a stretched one would come out with
    // other phases, and the seam with what has already been sent can be heard.
    const missing = renderer.needed(CHUNK).find((id) => !sounds.has(id)) ?? null
    stall(missing)
    if (missing) return
    const frame = renderer.position
    const left = new Float32Array(spare.pop() ?? new ArrayBuffer(CHUNK * 4))
    const right = new Float32Array(spare.pop() ?? new ArrayBuffer(CHUNK * 4))
    for (let i = 0; i < CHUNK; i += HOP) renderer.render(left.subarray(i, i + HOP), right.subarray(i, i + HOP))
    queued++
    const last = renderer.position >= length
    speaker.postMessage({ type: 'chunk', chunk: { take, frame, left, right, last } } satisfies ToSpeaker, [left.buffer, right.buffer])
  }
  if (++sinceLook >= 20) {
    sinceLook = 0
    lookAhead()
  }
}

function stall(id: string | null): void {
  if (waiting === id) return
  waiting = id
  page.postMessage({ type: 'waiting', id })
  if (id) lookAhead()
}

// ---- manners -------------------------------------------------------------------------------------------------------------

const door = new MessageChannel()
const outside: (() => void)[] = []
door.port1.onmessage = () => outside.shift()?.()

/** Lets in whatever is waiting at the door: news from the speaker, another order. */
function breath(): Promise<void> {
  return new Promise((resolve) => {
    outside.push(resolve)
    door.port2.postMessage(null)
  })
}
