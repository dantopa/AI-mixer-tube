import * as ort from 'onnxruntime-web/wasm'
import glueUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url'
import runtimeUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import modelUrl from '../../../models/beats.onnx?url'
import { analyze, NoBeatError, sketch } from '../../core/analysis/analyze.ts'
import type { BeatNet } from '../../core/analysis/beatNet.ts'
import { MEL_BANDS } from '../../core/analysis/mel.ts'
import type { FromEar, ToEar } from './ear.protocol.ts'

/** The thread that listens to songs: one at a time, in the order they are asked for. */
const page = self as unknown as { postMessage(m: FromEar, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<ToEar>) => void) | null }

/** The network was prepared for exactly this many frames (tools/prepare_model.py). */
const FRAMES = 750

// Its own files, not a copy inside this one: its helper threads load the glue again, and must not run this file.
ort.env.wasm.wasmPaths = { wasm: runtimeUrl, mjs: glueUrl }
// More threads need a cross-origin isolated page; where there is none, ONNX Runtime falls back to one by itself.
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, Math.max(1, (navigator.hardwareConcurrency ?? 2) - 1)) : 1

let session: Promise<ort.InferenceSession> | null = null

const net: BeatNet = async (mel, frames) => {
  session ??= ort.InferenceSession.create(modelUrl, { executionProviders: ['wasm'] })
  let input = mel
  if (frames < FRAMES) {
    input = new Float32Array(FRAMES * MEL_BANDS)
    input.set(mel)
  }
  const out = await (await session).run({ spect: new ort.Tensor('float32', input, [1, FRAMES, MEL_BANDS]) })
  return { beat: (out.beat.data as Float32Array).slice(0, frames), downbeat: (out.downbeat.data as Float32Array).slice(0, frames) }
}

let queue: Promise<void> = Promise.resolve()

page.onmessage = ({ data }) => {
  queue = queue.then(() => listen(data))
}

async function listen({ job, left, right }: ToEar): Promise<void> {
  try {
    page.postMessage({ type: 'sketch', job, analysis: sketch({ left, right }) })
    const analysis = await analyze({ left, right }, net, {
      progress: (step, share) => page.postMessage({ type: 'progress', job, step, share }),
      wave: (wave) => page.postMessage({ type: 'wave', job, wave }),
    })
    page.postMessage({ type: 'heard', job, analysis })
  } catch (e) {
    page.postMessage({ type: 'failed', job, reason: e instanceof NoBeatError ? 'no-beat' : 'error', message: e instanceof Error ? e.message : String(e) })
  }
}
