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
    wavFile('Los Tests - Uno.wav', playSong({ bpm: 92, seed: 3, arrangement: [['verse', 8], ['chorus', 8], ['outro', 8]] })),
    wavFile('Los Tests - Dos.wav', playSong({ bpm: 95, seed: 9, root: 5, arrangement: [['intro', 8], ['chorus', 16]] })),
    wavFile('Los Tests - Tres.wav', playSong({ bpm: 94, seed: 5, root: 7, arrangement: [['verse', 8], ['chorus', 16]] })),
  ]
  app = await serve()
})
afterAll(() => app?.stop())

const titles = (page: Page) => page.locator('.songs > li .row-text strong').allTextContents()
const change = (page: Page, i = 0) => page.evaluate((i) => JSON.stringify(window.booth.plan.value!.transitions[i]), i)
const at = (page: Page) => page.evaluate(() => window.booth.heard() / 44_100)

/** Every song heard, and the plan made for the order on the page. */
const planned = (page: Page) => page.waitForFunction(() => window.booth.plan.value?.songs.join() === window.booth.songs.value.map((s) => s.id).join() && window.booth.songs.value.every((s) => window.booth.analysisOf(s.id)), null, { timeout: 45_000 })

describe('the app in the hands of a person', () => {
  it('goes from an empty page to a set changed to taste', async () => {
    const stage = await Stage.open(app.browser, app.url, { ...devices['Pixel 7'] })
    const { page } = stage
    await expect.poll(() => page.getByRole('heading', { level: 1 }).textContent()).toContain('Tirale temas')
    await page.setInputFiles('.welcome input[type=file]', files)
    expect(await titles(page)).toEqual(['Uno', 'Dos', 'Tres'])

    // It plays before it has finished listening.
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await page.waitForFunction(() => window.booth.heard() > 0.3 * 44_100, null, { timeout: 8000 })
    expect(await page.evaluate(() => window.booth.hearing.value.get(window.booth.now.value.id!)!.state)).toBe('listening')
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

    // The order: with the keyboard on the handle, then by dragging it.
    const order = await titles(page)
    await page.getByRole('button', { name: /^Mover/ }).last().focus()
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
    expect(await page.evaluate(() => window.booth.dry)).toBeLessThanOrEqual(1)
    expect(stage.complaints).toEqual([])
    await stage.close()
  })
})
