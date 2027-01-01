import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { serve, Stage } from './stage.ts'

const ANDROID = 'Mozilla/5.0 (Linux; Android 17; Pixel 10 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36'
const LINK = 'https://music.youtube.com/watch?v=abc123&si=xyz'
/** What a phone opens when somebody chooses the app in the "share" menu. */
const shared = (url: string) => `${url}?${new URLSearchParams({ title: 'Fuiste', text: `Escuchá Fuiste en YouTube Music ${LINK}` })}`

let app: { url: string; browser: Browser; stop: () => Promise<void> }
/** The whole browser is a phone's, service workers included: a page alone would not do. */
let phone: Browser
beforeAll(async () => {
  app = await serve()
  phone = await chromium.launch({ args: [`--user-agent=${ANDROID}`] })
})
afterAll(async () => {
  await phone?.close()
  await app?.stop()
})

/** Says to the page that it is the app installed on the phone: its own window, no address bar. */
const installed = () => {
  const ask = matchMedia
  window.matchMedia = (query) => (query === '(display-mode: standalone)' ? ({ matches: true } as MediaQueryList) : ask.call(window, query))
}

const asked = (page: Page) => page.getByRole('searchbox', { name: 'Buscar' }).inputValue()

describe('something shared from another app', () => {
  it('opens the app looking for it, and is not asked for again on the next visit', async () => {
    const stage = await Stage.open(phone, shared(app.url))
    const { page } = stage
    await page.getByRole('heading', { name: 'Sumar temas' }).waitFor()
    expect(await asked(page)).toBe(LINK)
    expect(page.url()).toBe(app.url)
    await page.reload()
    await page.getByRole('heading', { level: 1, name: 'Tirale temas' }).waitFor()
    expect(await page.getByRole('heading', { name: 'Sumar temas' }).count()).toBe(0)
    await stage.close()
  })

  it('does not load the page again, which would stop the music, when it is already open', async () => {
    const stage = await Stage.open(phone, app.url)
    const { page } = stage
    await page.waitForFunction(() => navigator.serviceWorker.controller)
    await page.evaluate(installed)
    await page.evaluate(() => Object.assign(window, { sameAsBefore: true }))
    // The browser gives up loading it: that is the idea.
    await page.goto(shared(app.url)).catch(() => {})
    await page.getByRole('heading', { name: 'Sumar temas' }).waitFor()
    expect(await page.evaluate(() => 'sameAsBefore' in window)).toBe(true)
    expect(await asked(page)).toBe(LINK)
    await stage.close()
  })

  it('is loaded like any other address in a tab: the window that was called to the front is another one', async () => {
    const stage = await Stage.open(phone, app.url)
    const { page } = stage
    await page.waitForFunction(() => navigator.serviceWorker.controller)
    await page.evaluate(() => Object.assign(window, { sameAsBefore: true }))
    await page.goto(shared(app.url))
    await page.getByRole('heading', { name: 'Sumar temas' }).waitFor()
    expect(await page.evaluate(() => 'sameAsBefore' in window)).toBe(false)
    await stage.close()
  })
})
