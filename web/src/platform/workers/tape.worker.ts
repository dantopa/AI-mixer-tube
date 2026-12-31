import { registerMp3Encoder } from '@mediabunny/mp3-encoder'
import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  canEncodeAudio,
  Mp3OutputFormat,
  Output,
  QUALITY_HIGH,
  StreamTarget,
  WavOutputFormat,
  type StreamTargetChunk,
} from 'mediabunny'
import { SAMPLE_RATE } from '../../core/audio.ts'
import { compact } from '../../core/engine/compact.ts'
import { SetRenderer } from '../../core/engine/renderer.ts'
import { HOP, type ReadSource } from '../../core/engine/vocoder.ts'
import { compileSet } from '../../core/mix/set.ts'
import { giveBack } from '../memory.ts'
import type { FromTape, TapeFormat, ToTape } from './tape.protocol.ts'

/**
 * Records the whole set to a file, as fast as the machine goes: the same renderer that plays it, with an encoder where the
 * speaker was. It holds the sound of the songs around the point being recorded and no more.
 */
const page = self as unknown as { postMessage(m: FromTape): void; onmessage: ((e: MessageEvent<ToTape>) => void) | null }

/** Three quarters of a second at a time. */
const BLOCK = 64 * HOP

const sounds = new Map<string, ReadSource>()
const asked = new Map<string, { resolve: () => void; reject: (e: Error) => void }>()

page.onmessage = ({ data: m }) => {
  if (m.type === 'start') {
    record(m).then(
      (file) => page.postMessage({ type: 'done', file }),
      (e: unknown) => page.postMessage({ type: 'failed', message: e instanceof Error ? e.message : String(e) }),
    )
  } else if (m.type === 'sound') {
    sounds.set(m.id, compact(m.left, m.right))
    giveBack(m.left, m.right)
    asked.get(m.id)?.resolve()
  } else {
    asked.get(m.id)?.reject(new Error(`No sound for ${m.id}`))
  }
}

async function record({ songs, transitions, format, title, notes }: Extract<ToTape, { type: 'start' }>): Promise<Blob> {
  const { timeline } = compileSet(songs, transitions)
  const renderer = new SetRenderer(timeline, (id) => sounds.get(id) ?? null)
  const { target, finish } = await place(format)
  const output = new Output({
    format: format === 'mp3' ? new Mp3OutputFormat() : new WavOutputFormat({ large: timeline.length > 2 ** 28 }),
    target,
  })
  if (format === 'mp3' && !(await canEncodeAudio('mp3'))) registerMp3Encoder()
  const source = new AudioSampleSource(format === 'mp3' ? { codec: 'mp3', quality: QUALITY_HIGH } : { codec: 'pcm-s16' })
  output.addAudioTrack(source)
  output.setMetadataTags({ title, artist: 'Bagracho DJ', comment: notes })
  await output.start()

  for (let done = 0; done < timeline.length; done += BLOCK) {
    const soon = renderer.needed(BLOCK + HOP)
    for (const id of soon) if (!sounds.has(id)) await ask(id)
    for (const id of sounds.keys()) if (!soon.includes(id)) sounds.delete(id)
    const data = new Float32Array(2 * BLOCK)
    for (let i = 0; i < BLOCK; i += HOP) renderer.render(data.subarray(i, i + HOP), data.subarray(BLOCK + i, BLOCK + i + HOP))
    const sample = new AudioSample({
      data,
      format: 'f32-planar',
      numberOfChannels: 2,
      sampleRate: SAMPLE_RATE,
      timestamp: done / SAMPLE_RATE,
    })
    await source.add(sample)
    sample.close()
    page.postMessage({ type: 'progress', share: Math.min(1, (done + BLOCK) / timeline.length) })
  }
  await output.finalize()
  return finish(output.format.mimeType)
}

function ask(id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    asked.set(id, { resolve, reject })
    page.postMessage({ type: 'needs', id })
  })
}

interface DiskFile {
  write(data: Uint8Array, options: { at: number }): number
  flush(): void
  close(): void
}

/** On the browser's own disk where it lets us, since an hour of music is a lot of memory for a phone; in memory otherwise. */
async function place(format: TapeFormat): Promise<{ target: StreamTarget | BufferTarget; finish: (type: string) => Promise<Blob> }> {
  try {
    const folder = await navigator.storage.getDirectory()
    const name = `enganchado.${format}`
    await folder.removeEntry(name).catch(() => {})
    const handle = await folder.getFileHandle(name, { create: true })
    // Only workers have it, and the page's types do not know about it.
    const disk = await (handle as unknown as { createSyncAccessHandle(): Promise<DiskFile> }).createSyncAccessHandle()
    const target = new StreamTarget(
      new WritableStream<StreamTargetChunk>({ write: ({ data, position }) => void disk.write(data, { at: position }) }),
      { chunked: true, chunkSize: 2 ** 20 },
    )
    return {
      target,
      finish: async (type) => {
        disk.flush()
        disk.close()
        return (await handle.getFile()).slice(0, undefined, type)
      },
    }
  } catch {
    const target = new BufferTarget()
    return { target, finish: async (type) => new Blob([target.buffer!], { type }) }
  }
}
