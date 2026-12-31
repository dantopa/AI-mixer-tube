import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Browser } from 'playwright-core'
import type { Booth } from '../../src/app/booth.ts'
import type { Analysis } from '../../src/core/analysis/analyze.ts'
import { SAMPLE_RATE } from '../../src/core/audio.ts'
import { compact } from '../../src/core/engine/compact.ts'
import { SetRenderer } from '../../src/core/engine/renderer.ts'
import { HOP } from '../../src/core/engine/vocoder.ts'
import { compileSet } from '../../src/core/mix/set.ts'
import type { Transition } from '../../src/core/mix/transition.ts'
import { playSong, type Song } from '../fixtures/band.ts'
import { serve, Stage, wavFile } from './stage.ts'

declare global {
  interface Window {
    booth: Booth
  }
}

let app: { url: string; browser: Browser; stop: () => Promise<void> }
let songs: Record<string, Song>

beforeAll(async () => {
  songs = {
    'uno.wav': playSong({ bpm: 92, seed: 3, arrangement: [['verse', 8], ['chorus', 8], ['outro', 8]] }),
    'dos.wav': playSong({ bpm: 95, seed: 9, root: 5, arrangement: [['intro', 8], ['chorus', 16]] }),
  }
  app = await serve()
})

afterAll(() => app?.stop())

/** Plain data out of the page, typed arrays included. */
const pull = <T>(stage: Stage, f: () => T): Promise<T> =>
  stage.page
    .evaluate(`JSON.stringify((${f})(), (k, v) => ArrayBuffer.isView(v) ? { type: v.constructor.name, data: Array.from(v) } : v)`)
    .then((s) => JSON.parse(s as string, (_, v) => (v && typeof v === 'object' && 'type' in v && 'data' in v && typeof v.type === 'string' && v.type.endsWith('Array') ? new (globalThis as never as Record<string, new (d: number[]) => unknown>)[v.type](v.data) : v)) as T)

describe('the sound in a real browser', () => {
  it('plays a mix sample for sample as it was planned, without a gap', async () => {
    const stage = await Stage.open(app.browser, app.url)
    const { page } = stage
    await page.setInputFiles('input[type=file]', Object.entries(songs).map(([name, song]) => wavFile(name, song)))
    await page.waitForFunction(() => window.booth.plan.value?.transitions.length === 1, null, { timeout: 45_000 })
    const known = await pull(stage, () => ({ songs: window.booth.songs.value.map((s) => ({ id: s.id, analysis: window.booth.analysisOf(s.id)! })), transitions: window.booth.plan.value!.transitions }))
    const set = compileSet(known.songs as { id: string; analysis: Analysis }[], known.transitions as Transition[])

    await stage.record()
    await page.evaluate(() => window.booth.hearChange(window.booth.changes.value[0], 2))
    await page.evaluate(() => window.booth.play())
    const mix = (set.spans[1].alone - set.spans[1].enters) / SAMPLE_RATE
    await page.waitForTimeout((mix + 4) * 1000)
    const tape = await stage.tape()

    // The same stretch, from the same description, rendered here.
    const from = set.spans[1].enters - 2 * SAMPLE_RATE
    const shelf = Object.fromEntries(known.songs.map(({ id }) => [id, compact(songs[id.split('|')[0]].left, songs[id.split('|')[0]].right)]))
    const renderer = new SetRenderer(set.timeline, (id) => shelf[id])
    renderer.seek(from)
    const hops = Math.ceil(((mix + 3) * SAMPLE_RATE) / HOP)
    const left = new Float32Array(hops * HOP)
    const right = new Float32Array(hops * HOP)
    for (let k = 0; k < hops; k++) renderer.render(left.subarray(k * HOP, (k + 1) * HOP), right.subarray(k * HOP, (k + 1) * HOP))

    // Line the two up on a stretch well after the 8 ms fade the speaker opens with.
    const probe = 12_000
    const heard = tape.left.findIndex((v) => Math.abs(v) > 1e-6)
    expect(heard).toBeGreaterThanOrEqual(0)
    let shift = 0
    let best = Infinity
    for (let s = heard - 6000; s <= heard + 100; s++) {
      let d = 0
      for (let i = probe; i < probe + 256; i++) d += Math.abs(tape.left[s + i] - left[i])
      if (d < best) {
        best = d
        shift = s
      }
    }
    let worst = 0
    const n = Math.min(left.length, tape.left.length - shift)
    for (let i = 8000; i < n; i++) worst = Math.max(worst, Math.abs(tape.left[shift + i] - left[i]), Math.abs(tape.right[shift + i] - right[i]))
    console.log({ bpm: known.songs.map((s) => s.analysis.grid.bpm.toFixed(2)), style: known.transitions[0].style, mix, seconds: n / SAMPLE_RATE, worst, dry: await page.evaluate(() => window.booth.dry) })
    expect(await page.evaluate(() => window.booth.dry)).toBe(0)
    expect(n / SAMPLE_RATE).toBeGreaterThan(mix + 2)
    expect(worst).toBeLessThan(1e-4)
    expect(stage.complaints).toEqual([])
    await stage.close()
  }, 60_000)
})
