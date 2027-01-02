import { copyFileSync, readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Browser, Page } from 'playwright-core'
import { devices } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Booth } from '../../src/app/booth.ts'
import { playSong } from '../fixtures/band.ts'
import { serve, Stage, wavFile } from './stage.ts'

declare global {
  interface Window {
    booth: Booth
  }
}

let app: { url: string; browser: Browser; stop: () => Promise<void> }
let files: string[]

beforeAll(async () => {
  files = [
    wavFile(
      'Los Tests - Uno.wav',
      playSong({
        bpm: 92,
        seed: 3,
        arrangement: [
          ['verse', 8],
          ['chorus', 8],
          ['outro', 8],
        ],
      }),
    ),
    wavFile(
      'Los Tests - Dos.wav',
      playSong({
        bpm: 95,
        seed: 9,
        root: 5,
        arrangement: [
          ['intro', 8],
          ['chorus', 16],
        ],
      }),
    ),
    wavFile(
      'Los Tests - Tres.wav',
      playSong({
        bpm: 94,
        seed: 5,
        root: 7,
        arrangement: [
          ['verse', 8],
          ['chorus', 16],
        ],
      }),
    ),
  ]
  app = await serve()
})
afterAll(() => app?.stop())

const titles = (page: Page) => page.locator('.songs > li .row-text strong').allTextContents()
const change = (page: Page, i = 0) => page.evaluate((i) => JSON.stringify(window.booth.plan.value!.transitions[i]), i)
const at = (page: Page) => page.evaluate(() => window.booth.heard() / 44_100)

/** Every song heard, and the plan made for the order on the page. */
const planned = (page: Page) =>
  page.waitForFunction(
    () =>
      window.booth.songs.value.length > 0 &&
      window.booth.plan.value?.songs.join() === window.booth.songs.value.map((s) => s.id).join() &&
      window.booth.songs.value.every((s) => window.booth.analysisOf(s.id)),
    null,
    { timeout: 45_000 },
  )

describe('the app in the hands of a person', () => {
  it('says so when the browser is too old, instead of staying black', async () => {
    const context = await app.browser.newContext()
    const page = await context.newPage()
    await page.addInitScript(() => delete (window as { Worker?: unknown }).Worker)
    await page.goto(app.url)
    await expect.poll(() => page.locator('body').innerText()).toContain('No pude arrancar en este navegador')
    await context.close()
  })

  it('does not leave that note over an app that did start', async () => {
    const context = await app.browser.newContext()
    const page = await context.newPage()
    const seen: string[] = []
    await page.exposeFunction('saw', (text: string) => seen.push(text))
    await page.addInitScript(() =>
      addEventListener('DOMContentLoaded', () => {
        const box = document.getElementById('app')!
        const { saw } = window as unknown as { saw: (text: string) => void }
        const picture = document.body.appendChild(new Image())
        picture.dispatchEvent(new Event('error'))
        saw(box.innerText)
        dispatchEvent(new Event('error'))
        saw(box.innerText)
      }),
    )
    await page.goto(app.url)
    await expect.poll(() => page.getByRole('heading', { level: 1 }).textContent()).toContain('Tirale temas')
    expect(seen).toEqual(['', expect.stringContaining('No pude arrancar')])
    expect(await page.locator('.sorry').count()).toBe(0)
    await context.close()
  })

  it('opens the desk at its top, and draws the covers that do not come', async () => {
    // Like archive.org: whoever asks may read its songs, but it never says so about its pictures.
    const theirs = http.createServer((q, r) => {
      if (q.url === '/song.wav') r.writeHead(200, { 'access-control-allow-origin': '*' }).end(readFileSync(files[0]))
      else if (q.url === '/cover.svg')
        r.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>')
      else r.writeHead(404).end()
    })
    await new Promise<void>((listening) => theirs.listen(0, '127.0.0.1', listening))
    const host = `http://127.0.0.1:${(theirs.address() as AddressInfo).port}`
    const song = (id: string, cover: string) => ({
      id,
      title: id,
      artists: ['Los Tests'],
      durationSec: 60,
      url: `${host}/song.wav`,
      cover: host + cover,
    })
    const list = {
      name: 'Prueba',
      blurb: '',
      credit: { text: '', url: host, licence: '' },
      songs: [song('Con tapa', '/cover.svg'), song('Sin tapa', '/no')],
    }
    const context = await app.browser.newContext({ ...devices['iPhone SE'], serviceWorkers: 'block' })
    try {
      const page = await context.newPage()
      await page.route('**/sampler/songs.json', (route) => route.fulfill({ json: list }))
      await page.goto(app.url)
      const button = page.getByRole('button', { name: 'Probar con Prueba' })
      await button.waitFor()
      // The smallest phone there is: the last button is a little further down.
      await page.evaluate(() => scrollTo(0, 999))
      expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0)
      await button.evaluate((b) => (b as HTMLButtonElement).click())
      await expect.poll(() => titles(page)).toEqual(['Con tapa', 'Sin tapa'])
      expect(await page.evaluate(() => scrollY)).toBe(0)
      const covers = page.locator('.songs > li .cover')
      await expect.poll(() => covers.first().evaluate((c) => c instanceof HTMLImageElement && c.naturalWidth)).toBe(9)
      await covers.last().scrollIntoViewIfNeeded()
      await expect.poll(() => covers.last().evaluate((c) => c.tagName)).toBe('svg')
    } finally {
      await context.close()
      theirs.closeAllConnections()
      theirs.close()
    }
  })

  it('leaves room for every song in the sheet that adds them', async () => {
    const context = await app.browser.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' })
    const page = await context.newPage()
    const songs = Array.from({ length: 14 }, (_, i) => ({ id: `${i}`, title: `Tema ${i}`, artists: ['Los Tests'], url: '/no.mp3' }))
    await page.route('**/sampler/songs.json', (route) =>
      route.fulfill({ json: { name: 'Prueba', blurb: '', credit: { text: '', url: '', licence: '' }, songs } }),
    )
    await page.goto(app.url)
    await page.getByRole('button', { name: 'Probar con Prueba' }).click()
    await expect.poll(async () => (await titles(page)).length).toBe(14)
    await page.getByRole('button', { name: 'Sumar', exact: true }).click()
    await expect.poll(() => page.locator('.tune').count()).toBe(14)
    // Each part of the sheet starts where the one above has ended.
    const parts = await page.locator('.sheet-body > *').evaluateAll((all) =>
      all.map((part) => {
        const inside = [part, ...part.querySelectorAll('*')].map((e) => e.getBoundingClientRect())
        return { top: part.getBoundingClientRect().top, bottom: Math.max(...inside.map((r) => r.bottom)) }
      }),
    )
    expect(parts.length).toBeGreaterThan(2)
    for (let i = 1; i < parts.length; i++) expect(parts[i].top).toBeGreaterThanOrEqual(parts[i - 1].bottom)
    await context.close()
  })

  it('fits the narrowest phone, however long the names are', async () => {
    const [who, what] = ['Supercalifragilisticoespialidosos y su Orquesta', 'Comunicación fallida con el planeta Kngor']
    const longer = files.slice(0, 2).map((file, i) => {
      const copy = file.replace(/[^/]+$/, `${who} - ${what}, parte ${i + 1}.wav`)
      copyFileSync(file, copy)
      return copy
    })
    const stage = await Stage.open(app.browser, app.url, { ...devices['iPhone SE'] })
    const { page } = stage
    /** What sticks out of the screen, or of the open sheet. */
    const wide = () =>
      page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('dialog[open], dialog[open] .sheet-body')]
          .filter((e) => e.scrollWidth > e.clientWidth)
          .map((e) => `${e.className || e.tagName}: ${e.scrollWidth} in ${e.clientWidth}`),
      )
    await stage.choose(longer)
    await planned(page)
    expect(await wide()).toEqual([])
    const press = (name: string) => page.getByRole('button', { name, exact: true }).last()
    const sheets = {
      'a song': page.locator('.row-song').first(),
      'a change': page.locator('.joint').first(),
      saving: press('Guardar el enganchado'),
      settings: press('Ajustes'),
      adding: press('Sumar'),
    }
    for (const [name, button] of Object.entries(sheets)) {
      await button.click()
      await page.locator('dialog[open] .sheet-body').waitFor()
      expect({ sheet: name, wide: await wide() }).toEqual({ sheet: name, wide: [] })
      await page.keyboard.press('Escape')
      await expect.poll(() => page.locator('dialog[open]').count()).toBe(0)
    }
    await stage.close()
  }, 60_000)

  it('goes from an empty page to a set changed to taste', async () => {
    const stage = await Stage.open(app.browser, app.url, { ...devices['Pixel 7'] })
    const { page } = stage
    await expect.poll(() => page.getByRole('heading', { level: 1 }).textContent()).toContain('Tirale temas')
    await stage.choose(files)
    await expect.poll(() => titles(page), { timeout: 5000 }).toEqual(['Uno', 'Dos', 'Tres'])

    // It plays before it has finished listening.
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await page.waitForFunction(() => window.booth.heard() > 0.3 * 44_100, null, { timeout: 8000 })
    expect(await page.evaluate(() => window.booth.analysisOf(window.booth.now.value.id!))).toBeNull()
    await planned(page)

    // Another idea for the first change, heard from a little before it.
    const before = await change(page)
    await page.locator('.joint').first().click()
    await page.getByRole('button', { name: 'Probá otro' }).click()
    await expect.poll(() => change(page)).not.toBe(before)
    const enters = await page.evaluate(() => window.booth.changes.value[0].enters / 44_100)
    await expect.poll(() => at(page)).toBeGreaterThan(enters - 4.3)
    expect(await at(page)).toBeLessThan(enters)

    // By hand, and back to the DJ's own.
    await page.getByText('Corte en el uno', { exact: true }).click()
    await expect.poll(async () => JSON.parse(await change(page)).style).toBe('cut')
    await page.getByRole('button', { name: 'Que lo elija él' }).click()
    await expect.poll(() => change(page)).toBe(before)
    await page.getByRole('button', { name: 'Cerrar' }).click()
    await page.getByRole('button', { name: /^Volver a/ }).click()
    await expect.poll(() => at(page)).toBeLessThan(enters - 6)

    // A sheet that closes itself gives the focus back to the button that opened it.
    const row = page.locator('.row-song').first()
    await row.focus()
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Saltar a este tema' }).click()
    await expect.poll(() => row.evaluate((b) => b === document.activeElement)).toBe(true)
    await expect.poll(() => at(page)).toBeLessThan(3)

    // The order: with the keyboard on the handle, then by dragging it.
    const order = await titles(page)
    await page
      .getByRole('button', { name: /^Mover/ })
      .last()
      .focus()
    await page.keyboard.press('ArrowUp')
    await expect.poll(() => titles(page)).toEqual([order[0], order[2], order[1]])
    expect(await page.getByRole('checkbox', { name: 'Lo ordena él' }).isChecked()).toBe(false)
    // Rows travel to their new place: take hold of them once they are there.
    await page.waitForTimeout(500)
    const grips = page.locator('[data-grip]')
    await grips.last().evaluate((g) => g.scrollIntoView({ block: 'nearest' }))
    const [from, to] = [(await grips.last().boundingBox())!, (await grips.first().boundingBox())!]
    await page.mouse.move(from.x + 20, from.y + 20)
    await page.mouse.down()
    await page.mouse.move(to.x + 20, to.y - 20, { steps: 6 })
    await page.waitForTimeout(80)
    await page.mouse.up()
    await expect.poll(() => titles(page)).toEqual(order)

    // And one out.
    await page.locator('.row-song').last().click()
    await page.getByRole('button', { name: 'Sacarlo del enganchado' }).click()
    await expect.poll(() => titles(page)).toEqual(order.slice(0, 2))
    expect(await page.evaluate(() => window.booth.dry)).toBe(0)
    expect(stage.complaints).toEqual([])
    await stage.close()
  })

  it('takes one song out of the list in a tap', async () => {
    const { page, ...stage } = await Stage.open(app.browser, app.url, { viewport: { width: 360, height: 800 }, deviceScaleFactor: 2 }).then(
      (s) => ({
        page: s.page,
        choose: s.choose.bind(s),
      }),
    )
    await stage.choose(files)
    await page
      .getByRole('button', { name: /^Quitar / })
      .first()
      .waitFor()
    const before = await page.evaluate(() => window.booth.songs.value.length)
    await page.locator('.songs').scrollIntoViewIfNeeded()
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
    await page
      .getByRole('button', { name: /^Quitar / })
      .first()
      .click()
    await expect.poll(() => page.evaluate(() => window.booth.songs.value.length)).toBe(before - 1)
    await page.context().close()
  })

  it('only warns, the first time somebody goes back on Android with music on', async () => {
    const userAgent = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36'
    const { page } = await Stage.open(app.browser, app.url, { userAgent })
    await page.getByRole('button', { name: 'Elegir temas' }).waitFor()
    const warning = page.getByText('Atrás otra vez para salir')
    // On a computer, Esc is what "back" is there.
    await page.keyboard.press('Escape')
    await page.evaluate(() => void (window.booth.playing.value = true))
    expect(await warning.count()).toBe(0)
    // A panel goes first, and it is not a warning what it gets.
    await page.getByRole('button', { name: 'Buscar música' }).click()
    await page.getByRole('dialog').waitFor()
    await page.keyboard.press('Escape')
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
    expect(await warning.count()).toBe(0)
    await page.keyboard.press('Escape')
    await warning.waitFor()
    await page.context().close()
  })

  it('lets go of a song whose turn comes while it is being dragged', async () => {
    const stage = await Stage.open(app.browser, app.url, { viewport: { width: 900, height: 900 } })
    const { page } = stage
    await stage.choose(files)
    await planned(page)
    await page.evaluate(() => {
      window.booth.seek(window.booth.changes.value[0].enters - 8 * 44_100)
      return window.booth.play()
    })
    const grips = page.locator('[data-grip]')
    await expect.poll(() => grips.count()).toBe(2)
    const box = (await grips.first().boundingBox())!
    await page.mouse.move(box.x + 10, box.y + 10)
    await page.mouse.down()
    await page.mouse.move(box.x + 12, box.y + 60, { steps: 4 })
    const order = await titles(page)
    // Its turn: the handle goes away from under the finger, which is lifted somewhere else.
    await expect.poll(() => grips.count(), { timeout: 10_000 }).toBe(1)
    await page.mouse.move(450, 60, { steps: 3 })
    await page.mouse.up()
    await expect.poll(() => page.locator('[data-dragging]').count()).toBe(0)
    expect(await page.evaluate(() => document.documentElement.classList.contains('dragging'))).toBe(false)
    expect(await titles(page)).toEqual(order)
    expect(stage.complaints).toEqual([])
    await stage.close()
  })
})
