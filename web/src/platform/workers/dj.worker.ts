import { SAMPLE_RATE } from '../../core/audio.ts'
import { SetRenderer } from '../../core/engine/renderer.ts'
import { HOP, type ReadSource } from '../../core/engine/vocoder.ts'
import { Director } from '../../core/mix/director.ts'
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
let ahead = 0.35
let waiting: string | null = null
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
      replan()
      break
    case 'mix-now':
      if (director.mixNow(renderer.position)) replan()
      break
    case 'sound':
      sounds.set(m.id, stored(m.left, m.right))
      asked.delete(m.id)
      fill()
      break
    case 'no-sound':
      asked.delete(m.id)
      break
    case 'seek':
      renderer.seek(m.frame)
      take++
      queued = 0
      speaker?.postMessage({ type: 'take', take } satisfies ToSpeaker)
      lookAhead()
      fill()
      break
    case 'ahead':
      ahead = m.seconds
      fill()
      break
  }
}

/** Everything after what has already been mixed is thought again. */
function replan(): void {
  const { songs, transitions, facts, set } = director.direct(renderer.position)
  renderer.update(set.timeline)
  page.postMessage({
    type: 'planned',
    plan: { songs: songs.map((s) => s.id), spans: set.spans, transitions, facts, clocks: set.clocks.map((c) => c.at), length: set.timeline.length },
  })
  lookAhead()
  fill()
}

/** Asks for the sounds that will be needed and lets go of the ones that will not. */
function lookAhead(): void {
  const soon = renderer.needed(FORESIGHT)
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
    const frame = renderer.position
    const left = new Float32Array(spare.pop() ?? new ArrayBuffer(CHUNK * 4))
    const right = new Float32Array(spare.pop() ?? new ArrayBuffer(CHUNK * 4))
    for (let i = 0; i < CHUNK; i += HOP) {
      if (!renderer.render(left.subarray(i, i + HOP), right.subarray(i, i + HOP))) {
        // The renderer stays where it was: start this chunk over when the sound arrives.
        if (i > 0) renderer.seek(frame)
        spare.push(left.buffer, right.buffer)
        stall(renderer.needed(HOP).find((id) => !sounds.has(id)) ?? null)
        return
      }
    }
    stall(null)
    queued++
    speaker.postMessage({ type: 'chunk', chunk: { take, frame, left, right } } satisfies ToSpeaker, [left.buffer, right.buffer])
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

/** 16 bits per sample: a four-minute song takes 40 MB instead of 80. Scaled to its own peak, so nothing is clipped. */
function stored(left: Float32Array, right: Float32Array): ReadSource {
  let peak = 1e-6
  for (const x of [left, right]) for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]))
  const pack = (x: Float32Array) => {
    const out = new Int16Array(x.length)
    for (let i = 0; i < x.length; i++) out[i] = Math.round((x[i] * 32767) / peak)
    return out
  }
  const a = pack(left)
  const b = pack(right)
  const scale = peak / 32767
  return (start, count, l, r) => {
    for (let i = 0, j = start; i < count; i++, j++) {
      const inside = j >= 0 && j < a.length
      l[i] = inside ? a[j] * scale : 0
      r[i] = inside ? b[j] * scale : 0
    }
  }
}
