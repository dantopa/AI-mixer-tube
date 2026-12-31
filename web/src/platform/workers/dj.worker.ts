import { SAMPLE_RATE } from '../../core/audio.ts'
import { compact } from '../../core/engine/compact.ts'
import { SetRenderer } from '../../core/engine/renderer.ts'
import { HOP, type ReadSource } from '../../core/engine/vocoder.ts'
import { Director, playingIndex } from '../../core/mix/director.ts'
import { CHUNK, type FromSpeaker, type ToSpeaker } from '../audio/protocol.ts'
import type { FromDj, ToDj } from './dj.protocol.ts'

/**
 * The DJ's thread: it plans the set and mixes it, always a little ahead of the speaker. Neither the page nor the audio
 * thread ever waits for it, and it only holds the sound of the songs around the needle.
 */
const page = self as unknown as { postMessage(m: FromDj, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<ToDj>) => void) | null }

/** Ask for a song's sound this long before it is needed: time enough to fetch and decode it on a slow phone. */
const FORESIGHT = 45 * SAMPLE_RATE

const director = new Director()
const sounds = new Map<string, ReadSource>()
const asked = new Set<string>()
const renderer = new SetRenderer(director.direction.set.timeline, (id) => sounds.get(id) ?? null)
let speaker: MessagePort | null = null
let take = 0
let queued = 0
/** Seconds of finished sound to keep in front of the speaker: the page says how many. */
let ahead = 2
let waiting: string | null = null
let held: string[] = []
const spare: ArrayBuffer[] = []

page.onmessage = ({ data }) => {
  try {
    handle(data)
  } catch (e) {
    page.postMessage({ type: 'error', message: e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e) })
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
      speaker.postMessage({ type: 'take', take } satisfies ToSpeaker)
      fill()
      break
    case 'learn':
      director.learn(m.id, m.analysis)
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
      if (m.hear === undefined) replan()
      else hearAgain(m.from, m.to, m.hear)
      break
    case 'others': {
      const i = director.direction.songs.findIndex((s, k, all) => s.id === m.from && all[k + 1]?.id === m.to)
      page.postMessage({ type: 'others', from: m.from, to: m.to, transitions: i < 0 ? [] : director.others(i).map((p) => p.transition) })
      break
    }
    case 'mix-now':
      if (director.mixNow(renderer.position)) replan()
      break
    case 'sound':
      sounds.set(m.id, compact(m.left, m.right))
      asked.delete(m.id)
      fill()
      break
    case 'no-sound':
      asked.delete(m.id)
      break
    case 'hold':
      held = m.ids
      lookAhead()
      break
    case 'seek':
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

function jump(frame: number): void {
  renderer.seek(Math.max(0, frame))
  take++
  queued = 0
  speaker?.postMessage({ type: 'take', take } satisfies ToSpeaker)
}

/** Plays a change again from a little before it. The music goes back first: a change that has started cannot be touched. */
function hearAgain(from: string, to: string, seconds: number): void {
  const find = () => director.direction.songs.findIndex((s, k, all) => s.id === from && all[k + 1]?.id === to)
  const i = find()
  if (i < 0) return replan()
  const { set } = director.direct(director.direction.set.spans[i].alone)
  jump(set.spans[find() + 1].enters - seconds * SAMPLE_RATE)
  replan(renderer.position)
}

/** Everything after what has already been mixed is thought again. */
function replan(jumped?: number): void {
  const { songs, transitions, facts, set } = director.direct(renderer.position)
  renderer.update(set.timeline)
  page.postMessage({
    type: 'planned',
    plan: { songs: songs.map((s) => s.id), spans: set.spans, transitions, facts, clocks: set.clocks.map((c) => c.at), length: set.timeline.length, jumped },
  })
  lookAhead()
  fill()
}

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

let sinceLook = 0

function fill(): void {
  if (!speaker) return
  const goal = Math.ceil((ahead * SAMPLE_RATE) / CHUNK)
  while (queued < goal && !renderer.ended && renderer.position < director.direction.set.timeline.length) {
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
    const last = renderer.position >= director.direction.set.timeline.length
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
