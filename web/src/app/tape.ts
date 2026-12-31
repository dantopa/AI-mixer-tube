import { signal } from '@preact/signals'
import type { SetSong } from '../core/mix/set.ts'
import type { FromTape, TapeFormat, ToTape } from '../platform/workers/tape.protocol.ts'
import type { Booth } from './booth.ts'

export type TapeState =
  | { state: 'idle' }
  | { state: 'recording'; share: number }
  | { state: 'done'; file: File }
  /** [missing]: the song whose sound could not be had again, when that is why. */
  | { state: 'failed'; missing?: string }

/** Records the set as it is planned right now, without stopping the music. */
export class Tape {
  readonly state = signal<TapeState>({ state: 'idle' })
  private readonly booth: Booth
  private worker: Worker | null = null
  private stop = new AbortController()

  constructor(booth: Booth) {
    this.booth = booth
  }

  /** The songs of the set as the DJ plays them; null while one of them is still being listened to, or there are none. */
  private songs(): SetSong[] | null {
    const songs = (this.booth.plan.value?.songs ?? []).flatMap((id) => {
      const analysis = this.booth.playsWith(id)
      return analysis && !analysis.sketch ? [{ id, analysis }] : []
    })
    return songs.length > 0 && songs.length === this.booth.plan.value!.songs.length ? songs : null
  }

  get ready(): boolean {
    return this.songs() !== null
  }

  start(format: TapeFormat): void {
    this.cancel()
    const { booth } = this
    const plan = booth.plan.value
    const songs = this.songs()
    if (!plan || !songs) return
    const day = new Date().toLocaleDateString('sv-SE')
    const title = `Enganchado Bagracho ${day}`
    this.state.value = { state: 'recording', share: 0 }
    const { signal: stopped } = (this.stop = new AbortController())
    const worker = (this.worker = new Worker(new URL('../platform/workers/tape.worker.ts', import.meta.url), {
      type: 'module',
      name: 'tape',
    }))
    const tell = (m: ToTape, transfer: Transferable[] = []) => worker.postMessage(m, transfer)
    let missing: string | undefined
    worker.onmessage = async ({ data: m }: MessageEvent<FromTape>) => {
      switch (m.type) {
        case 'needs':
          try {
            const { left, right } = await booth.sound(m.id, stopped)
            tell({ type: 'sound', id: m.id, left, right }, [left.buffer, right.buffer])
          } catch {
            if (stopped.aborted) break
            missing = booth.songs.value.find((s) => s.id === m.id)?.title
            tell({ type: 'no-sound', id: m.id })
          }
          break
        case 'progress':
          this.state.value = { state: 'recording', share: m.share }
          break
        case 'done':
          this.state.value = { state: 'done', file: new File([m.file], `${title}.${format}`, { type: m.file.type }) }
          worker.terminate()
          break
        case 'failed':
          console.error('[tape]', m.message)
          this.state.value = { state: 'failed', missing }
          worker.terminate()
          break
      }
    }
    worker.onerror = () => (this.state.value = { state: 'failed' })
    tell({ type: 'start', songs, transitions: plan.transitions, format, title, notes: this.credits().join('\n') })
  }

  cancel(): void {
    this.stop.abort()
    this.worker?.terminate()
    this.worker = null
    this.state.value = { state: 'idle' }
  }

  /** The list of songs, with the credit of those whose licence asks for one. */
  credits(): string[] {
    const tunes = new Map(this.booth.songs.value.map((s) => [s.id, s]))
    return (this.booth.plan.value?.songs ?? []).flatMap((id) => {
      const t = tunes.get(id)
      if (!t) return []
      const { credit } = t
      return [
        `${t.artist ? `${t.artist}: ` : ''}${t.title}${credit ? ` (${[credit.text, credit.licence, credit.url].filter(Boolean).join(', ')})` : ''}`,
      ]
    })
  }
}
