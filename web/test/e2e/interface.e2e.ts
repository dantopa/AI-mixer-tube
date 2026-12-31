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
    await page.getByText('Eco', { exact: true }).click()
    await expect.poll(async () => JSON.parse(await change(page)).style).toBe('echo')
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
