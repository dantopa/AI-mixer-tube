import * as ort from 'onnxruntime-web/wasm'
import glueUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url'
import runtimeUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import modelUrl from '../../../models/beats.onnx?url'
import { analyze, NoBeatError, sketch } from '../../core/analysis/analyze.ts'
import type { BeatNet } from '../../core/analysis/beatNet.ts'
import { MEL_BANDS } from '../../core/analysis/mel.ts'
import { giveBack } from '../memory.ts'
import type { FromEar, ToEar } from './ear.protocol.ts'

/** The thread that listens to songs: one at a time, in the order they are asked for. */
const page = self as unknown as {
  postMessage(m: FromEar, transfer?: Transferable[]): void
  onmessage: ((e: MessageEvent<ToEar>) => void) | null
}

/** The network was prepared for exactly this many frames (tools/prepare_model.py). */
const FRAMES = 750

// Its own files, not a copy inside this one: its helper threads load the glue again, and must not run this file.
ort.env.wasm.wasmPaths = { wasm: runtimeUrl, mjs: glueUrl }
// More threads need a cross-origin isolated page; where there is none, ONNX Runtime falls back to one by itself.
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, Math.max(1, (navigator.hardwareConcurrency ?? 2) - 1)) : 1

let session: Promise<ort.InferenceSession> | null = null

/** Opens the network the first time it is needed. If it could not be fetched, the next song tries again. */
function network(): Promise<ort.InferenceSession> {
  if (!session) {
    const opening = open()
    opening.catch(() => (session = null))
    session = opening
  }
  return session
}

async function open(): Promise<ort.InferenceSession> {
  return ort.InferenceSession.create(await weights(), { executionProviders: ['wasm'] })
}

async function weights(): Promise<Uint8Array> {
  // Built to travel inside the code (MODEL_INSIDE in vite.config.ts), for hosts where not even a data: address can be fetched.
  if (modelUrl.startsWith('data:')) return Uint8Array.from(atob(modelUrl.slice(modelUrl.indexOf(',') + 1)), (c) => c.charCodeAt(0))
  const response = await fetch(modelUrl)
  if (!response.ok) throw new Error(`The beat network answered ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

const net: BeatNet = async (mel, frames) => {
  let input = mel
  if (frames < FRAMES) {
    input = new Float32Array(FRAMES * MEL_BANDS)
    input.set(mel)
  }
  const out = await (await network()).run({ spect: new ort.Tensor('float32', input, [1, FRAMES, MEL_BANDS]) })
  // The network keeps this thread to itself: a moment, to find out whether anybody still wants to know.
  await new Promise((resolve) => setTimeout(resolve))
  return { beat: (out.beat.data as Float32Array).slice(0, frames), downbeat: (out.downbeat.data as Float32Array).slice(0, frames) }
}

let queue: Promise<void> = Promise.resolve()
/** Jobs are numbered as they come: anything up to this one has been called off. */
let calledOff = 0

page.onmessage = ({ data }) => {
  if (data.type === 'cancel') calledOff = data.job
  else queue = queue.then(() => listen(data))
}

class CalledOff extends Error {}

async function listen({ job, left, right }: Extract<ToEar, { type: 'listen' }>): Promise<void> {
  const wanted = () => {
    if (job <= calledOff) throw new CalledOff()
  }
  try {
    wanted()
    page.postMessage({ type: 'sketch', job, analysis: sketch({ left, right }) })
    const analysis = await analyze({ left, right }, net, {
      progress: (step, share) => {
        wanted()
        page.postMessage({ type: 'progress', job, step, share })
      },
      wave: (wave) => page.postMessage({ type: 'wave', job, wave }),
      samplesDone: () => giveBack(left, right),
    })
    page.postMessage({ type: 'heard', job, analysis })
  } catch (e) {
    giveBack(left, right)
    if (e instanceof CalledOff) return
    page.postMessage({
      type: 'failed',
      job,
      reason: e instanceof NoBeatError ? 'no-beat' : 'error',
      message: e instanceof Error ? e.message : String(e),
    })
  }
}
