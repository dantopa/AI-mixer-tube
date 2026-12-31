import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import type { Browser, Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Booth } from '../../src/app/booth.ts'
import type { Analysis } from '../../src/core/analysis/analyze.ts'
import { compact } from '../../src/core/engine/compact.ts'
import { SetRenderer } from '../../src/core/engine/renderer.ts'
import { HOP } from '../../src/core/engine/vocoder.ts'
import { compileSet } from '../../src/core/mix/set.ts'
import { playSong, type Song } from '../fixtures/band.ts'
import { pull, serve, Stage, wavFile } from './stage.ts'

declare global {
  interface Window {
    booth: Booth
  }
}

let app: { url: string; browser: Browser; stop: () => Promise<void> }
const songs: Record<string, Song> = {
  'uno.wav': playSong({
    bpm: 92,
    seed: 3,
    arrangement: [
      ['verse', 8],
      ['chorus', 8],
      ['outro', 8],
    ],
  }),
  'dos.wav': playSong({
    bpm: 95,
    seed: 9,
    root: 5,
    arrangement: [
      ['intro', 8],
      ['chorus', 16],
    ],
  }),
}
beforeAll(async () => {
  app = await serve()
})
afterAll(() => app?.stop())

async function save(page: Page, format: string): Promise<string> {
  await page.getByText(format, { exact: true }).click()
  await page.getByRole('button', { name: 'Grabarlo' }).click()
  const waiting = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Bajarlo' }).click({ timeout: 45_000 })
  const file = await waiting
  expect(file.suggestedFilename()).toMatch(new RegExp(`^Enganchado Bagracho \\d{4}-\\d\\d-\\d\\d\\.${format.toLowerCase()}$`))
  return file.path()
}

describe('saving the set', () => {
  it('writes exactly what is heard, whole, as WAV and as MP3', async () => {
    const stage = await Stage.open(app.browser, app.url)
    const { page } = stage
    await stage.choose(Object.entries(songs).map(([name, song]) => wavFile(name, song)))
    await page.waitForFunction(
      () => window.booth.songs.value.every((s) => window.booth.analysisOf(s.id)) && window.booth.plan.value?.transitions.length === 1,
      null,
      { timeout: 45_000 },
    )
    await page.waitForTimeout(300)
    const known = await pull(stage, () => ({
      songs: window.booth.plan.value!.songs.map((id) => ({
        id,
        file: `${window.booth.songs.value.find((s) => s.id === id)!.title}.wav`,
        analysis: window.booth.analysisOf(id)!,
      })),
      transitions: window.booth.plan.value!.transitions,
    }))
    const { timeline } = compileSet(known.songs as { id: string; analysis: Analysis }[], known.transitions)
    const shelf = Object.fromEntries(known.songs.map(({ id, file }) => [id, compact(songs[file].left, songs[file].right)]))
    const renderer = new SetRenderer(timeline, (id) => shelf[id])

    await page.getByRole('button', { name: 'Guardar el enganchado' }).click()
    const wav = readFileSync(await save(page, 'WAV'))
    const start = wav.indexOf('data') + 8
    const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + start, wav.byteOffset + wav.length - ((wav.length - start) % 4)))
    expect(Math.abs(pcm.length / 2 - timeline.length)).toBeLessThan(64 * HOP)
    const [l, r] = [new Float32Array(HOP), new Float32Array(HOP)]
    let worst = 0
    for (let i = 0; i + HOP <= timeline.length; i += HOP) {
      renderer.render(l, r)
      for (let k = 0; k < HOP; k++)
        worst = Math.max(worst, Math.abs(l[k] - pcm[2 * (i + k)] / 32768), Math.abs(r[k] - pcm[2 * (i + k) + 1] / 32768))
    }
    expect(worst).toBeLessThan(2 / 32768)

    await page.getByRole('button', { name: 'Grabar otro' }).click()
    const mp3 = await save(page, 'MP3')
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', mp3]).toString())
    expect(probe.streams[0]).toMatchObject({ codec_name: 'mp3', sample_rate: '44100', channels: 2 })
    expect(Math.abs(Number(probe.format.duration) - timeline.length / 44_100)).toBeLessThan(1)
    expect(probe.format.tags.title).toMatch(/^Enganchado Bagracho/)
    expect(probe.format.tags.comment ?? JSON.stringify(probe.format.tags)).toContain('uno')
    console.log('mp3', probe.format.bit_rate, 'worst', worst)
    expect(stage.complaints).toEqual([])
    await stage.close()
  })
})
