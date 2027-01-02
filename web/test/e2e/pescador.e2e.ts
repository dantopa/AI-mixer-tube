import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Booth } from '../../src/app/booth.ts'
import { playSong, type SongSpec } from '../fixtures/band.ts'
import { serve, Stage, wavFile } from './stage.ts'

declare global {
  interface Window {
    booth: Booth
  }
}

/**
 * The app as it ships and the fisherman as it ships (`plugins/youtube/pescador.py`), with a pond instead of YouTube. The
 * browser is told that the app comes from the internet, so reaching the device takes the person's permission, as in real life.
 */
const SHORT: SongSpec['arrangement'] = [
  ['verse', 8],
  ['chorus', 8],
  ['outro', 8],
]
const SONGS = [
  { id: 'fuiste0001', title: 'Fuiste', artist: 'Gilda', spec: { bpm: 92, seed: 3, arrangement: SHORT } },
  {
    id: 'paisaje001',
    title: 'Gilda - Paisaje (Video Oficial)',
    artist: 'CumbiaTube',
    kind: 'MUSIC_VIDEO_TYPE_UGC',
    spec: { bpm: 95, seed: 9, root: 5, arrangement: SHORT },
  },
  { id: 'olvidala01', title: 'Olvídala', artist: 'Los Palmeras', spec: { bpm: 98, seed: 5, root: 7, arrangement: SHORT } },
  { id: 'laventa001', title: 'La ventanita', artist: 'Sombras', spec: { bpm: 94, seed: 21, root: 2, arrangement: SHORT } },
  { id: 'tonta00001', title: 'Tonta', artist: 'Ráfaga', spec: { bpm: 96, seed: 33, root: 9, arrangement: SHORT } },
]

let app: { url: string; browser: Browser; stop: () => Promise<void> }
let abroad: Browser
let pond: { address: string; process: ChildProcess }
let stage: Stage

/** The server, with its songs: resolves when it says where it is. */
async function castOff(port = 0): Promise<typeof pond> {
  const folder = mkdtempSync(join(tmpdir(), 'estanque-'))
  const cards = SONGS.map(({ spec, ...card }) => {
    renameSync(wavFile(`${card.id}.wav`, playSong(spec)), join(folder, `${card.id}.wav`))
    // Their cards say that they are longer: so short, they would not pass for songs.
    return { ...card, seconds: 180 }
  })
  writeFileSync(join(folder, 'songs.json'), JSON.stringify(cards))
  const child = spawn('python3', [join(import.meta.dirname, '../fixtures/pond.py'), folder, String(port)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const address = await new Promise<string>((said, failed) => {
    child.stdout.once('data', (d: Buffer) => said(d.toString().trim()))
    child.once('exit', (code) => failed(new Error(`the pond is dry (${code})`)))
  })
  return { address, process: child }
}

beforeAll(async () => {
  ;[app, pond] = await Promise.all([serve(), castOff()])
  const { port } = new URL(app.url)
  abroad = await chromium.launch({ args: [`--ip-address-space-overrides=127.0.0.1:${port}=public`] })
})
afterEach(() => stage?.close())
afterAll(async () => {
  pond?.process.kill()
  await abroad?.close()
  await app?.stop()
})

const allow = (page: Page) => page.context().grantPermissions(['local-network-access'], { origin: new URL(app.url).origin })
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })

/** Opens the app by the link the fisherman gives, and adds it. */
async function add(): Promise<Page> {
  stage = await Stage.open(abroad, `${app.url}#sumar=${encodeURIComponent(pond.address)}`, { viewport: { width: 390, height: 844 } })
  const { page } = stage
  await allow(page)
  await button(page, 'Ver qué pide').click()
  await button(page, 'Sumarla').click()
  await page.getByPlaceholder('Tema, artista o link').waitFor()
  return page
}

describe('the fisherman', () => {
  it('is offered again by his app if the page has lost him, and only then', async () => {
    const page = await add()
    const open = async () => {
      await page.goto('about:blank')
      await page.goto(`${app.url}#sumar=${encodeURIComponent(pond.address)}&falta=1&app=9.9`)
      await page.waitForFunction(() => window.booth && location.hash === '')
    }
    await open()
    expect(await page.getByRole('dialog').count()).toBe(0)
    await page.getByText(/^Página \d+\.\d+\.\d+, app 9\.9$/).waitFor()
    expect(await page.evaluate(() => window.booth.library.sources().some((s) => s.plugin && s.state === 'ready'))).toBe(true)
    await page.evaluate(() => window.booth.library.removePlugin(window.booth.library.sources().find((s) => s.plugin)!.id))
    await page.waitForTimeout(1000)
    await open()
    await page.getByRole('heading', { name: 'Una fuente nueva' }).waitFor()
  })

  it('asks for permission, says what it wants, and is added in two taps', async () => {
    stage = await Stage.open(abroad, `${app.url}#sumar=${encodeURIComponent(pond.address)}`)
    const { page } = stage
    await page.getByRole('heading', { name: 'Una fuente nueva' }).waitFor()
    // The address has the key in it: it does not stay in sight.
    expect(page.url()).toBe(app.url)
    await page.getByText('El navegador te puede preguntar').waitFor()
    await button(page, 'Ver qué pide').click()
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('permiso')
    await allow(page)
    await button(page, 'Ver qué pide').click()
    await page.getByText('abrir links de temas y de listas').waitFor()
    await button(page, 'Sumarla').click()
    await page.getByPlaceholder('Tema, artista o link').waitFor()
    expect(await page.evaluate(() => window.booth.library.sources().find((s) => s.plugin))).toMatchObject({
      name: 'YouTube Music',
      state: 'ready',
      mixes: true,
      links: true,
      similar: true,
    })
  })

  it('finds a song, and the music goes on by itself', async () => {
    const page = await add()
    await page.getByPlaceholder('Tema, artista o link').fill('gilda')
    // What somebody uploaded, with its real name.
    await button(page, 'Sumar Paisaje').waitFor()
    await button(page, 'Sumar Fuiste').click()
    await button(page, 'Cerrar').click()
    await button(page, 'Play').click()
    await page.waitForFunction(() => window.booth.heard() > 44_100, null, { timeout: 30_000 })
    // The radio brings the others, and they are mixed.
    await page.waitForFunction(() => (window.booth.plan.value?.songs.length ?? 0) >= 4, null, { timeout: 50_000 })
    expect(await page.evaluate(() => window.booth.fillers.value.size)).toBe(3)
    expect(await page.evaluate(() => window.booth.dry)).toBe(0)
    await page.getByText('Que no pare').waitFor()
  })

  it('opens a list somebody shared and adds all of it', async () => {
    const page = await add()
    await page.getByPlaceholder('Tema, artista o link').fill('Mirá esta lista https://music.youtube.com/playlist?list=PLbailanta&si=x')
    await page.getByRole('heading', { name: 'Bailanta del sábado' }).waitFor()
    await button(page, 'Sumar los 5').click()
    expect(await page.evaluate(() => window.booth.songs.value.map((s) => `${s.title}, ${s.artist}`))).toEqual([
      'Fuiste, Gilda',
      'Paisaje, Gilda',
      'Olvídala, Los Palmeras',
      'La ventanita, Sombras',
      'Tonta, Ráfaga',
    ])
  })

  it('offers to start his program when it is off, and goes on from where it was', async () => {
    const page = await add()
    const search = page.getByPlaceholder('Tema, artista o link')
    await search.fill('gilda')
    await button(page, 'Sumar Fuiste').click()
    const port = Number(new URL(pond.address).port)
    pond.process.kill()
    await new Promise((gone) => pond.process.once('exit', gone))
    await search.fill('sombras')
    // In the results, and behind them in the set.
    const results = page.getByRole('region', { name: 'Resultados' })
    await results.getByText('YouTube Music: su programa está apagado').waitFor()
    expect(await page.getByText('su programa está apagado').count()).toBe(2)
    const start = results.getByRole('link', { name: 'Prender' })
    expect(await start.getAttribute('href')).toBe('un-bagre://arriba')
    // Here nobody answers to that address: the program is started by hand, a moment after the tap.
    await start.click()
    pond = await castOff(port)
    await button(page, 'Sumar La ventanita').waitFor()
    expect(await page.getByText('su programa está apagado').count()).toBe(0)
    // The song he was bringing when he fell comes on its own.
    await button(page, 'Cerrar').click()
    await page.waitForFunction(() => window.booth.plan.value?.songs.length === 1, null, { timeout: 30_000 })
  })
})
