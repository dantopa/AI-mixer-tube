import { describe, expect, it, vi } from 'vitest'
import { Catalogue } from '../../src/sources/catalogue/catalogue.ts'
import { Scanner } from '../../src/sources/catalogue/scanner.ts'
import { SourceError } from '../../src/sources/errors.ts'
import { Registry } from '../../src/sources/registry.ts'
import { MemoryStore } from '../../src/sources/storage/store.ts'
import { Fake, settle, song, world } from './fake.ts'

const library = (n: number) => Array.from({ length: n }, (_, i) => song(`Tema ${i} de ${'abcdefghij'[i % 10]}`, `Banda ${i}`))

describe('reading a whole library in the background', () => {
  it('goes page by page, telling how far it is', async () => {
    const a = new Fake('a', { songs: library(7), pageSize: 3 })
    const { library: l } = await world([a])
    const seen: string[] = []
    l.onChange(() => seen.push(JSON.stringify(l.sources()[0].scan)))
    l.scan('a', true)
    expect(l.sources()[0].scan).toEqual({ found: 0, running: true })
    await settle(20)
    expect(l.sources()[0].scan).toEqual({ found: 7, total: 7, running: false })
    expect(seen.join()).toContain('"found":3')
    expect(l.recent(100)).toHaveLength(7)
  })

  it('goes on from where it was after being stopped, and after closing the app', async () => {
    const a = new Fake('a', { songs: library(9), pageSize: 3 })
    const asked: (string | undefined)[] = []
    let hold: (() => void) | null = null
    a.scanning = async (cursor, signal) => {
      asked.push(cursor)
      if (cursor === '3') await new Promise<void>((go, no) => ((hold = go), signal!.addEventListener('abort', () => no(signal!.reason))))
      const from = Number(cursor ?? 0)
      return { tracks: a.songs.slice(from, from + 3), total: 9, ...(from + 3 < 9 && { next: String(from + 3) }) }
    }
    const { library: l, again } = await world([a])
    l.scan('a', true)
    await settle()
    expect(l.sources()[0].scan).toEqual({ found: 3, total: 9, running: true })
    l.scan('a', false)
    await settle()
    expect(l.sources()[0].scan).toEqual({ found: 3, total: 9, running: false })

    // Another day it does not start by itself, because the person stopped it; asked to, it goes on from page two.
    const next = await again()
    await settle()
    expect(asked).toEqual([undefined, '3'])
    next.scan('a', true)
    await settle()
    hold!()
    await settle()
    expect(asked).toEqual([undefined, '3', '3', '6'])
    expect(next.sources()[0].scan).toEqual({ found: 9, total: 9, running: false })
    expect(next.recent(100)).toHaveLength(9)
  })

  it('picks itself up when nobody stopped it', async () => {
    const a = new Fake('a', { songs: library(6), pageSize: 2 })
    a.scanning = (cursor) => (cursor === '2' ? new Promise(() => {}) : Promise.resolve({ tracks: a.songs.slice(0, 2), next: '2' }))
    const { library: l, again } = await world([a])
    l.scan('a', true)
    await settle()
    await l.settled()
    a.scanning = null
    const next = await again()
    await settle(20)
    expect(next.sources()[0].scan).toMatchObject({ found: 6, running: false })
  })

  it('waits when its source is busy or out of reach, and stops when it has no permission until there is one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const a = new Fake('a', { songs: library(4), pageSize: 2 })
    const store = new MemoryStore()
    const [catalogue, registry] = await Promise.all([Catalogue.open(store), Registry.open(store)])
    registry.add(a)
    const scanner = await Scanner.open(catalogue, registry, store, { wait: 1 })
    registry.onChange = () => scanner.resume()
    const answers = [
      new SourceError('offline', 'x'),
      new SourceError('rate-limited', 'x', { retryAfterMs: 2 }),
      new SourceError('unauthorised', 'x'),
    ]
    a.scanning = async () => {
      const e = answers.shift()
      if (e) throw e
      return { tracks: a.songs }
    }
    scanner.set('a', true)
    await settle(20)
    expect(scanner.state('a')).toMatchObject({ found: 0, running: false })
    expect(answers).toHaveLength(0)
    a.become({ state: 'ready' })
    await settle(10)
    expect(scanner.state('a')).toMatchObject({ found: 4, running: false })
    warn.mockRestore()
  })

  it('stops insisting with a source that only fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const a = new Fake('a')
    const store = new MemoryStore()
    const [catalogue, registry] = await Promise.all([Catalogue.open(store), Registry.open(store)])
    registry.add(a)
    const scanner = await Scanner.open(catalogue, registry, store, { wait: 1, patience: 2, insists: 3 })
    let asked = 0
    a.scanning = async () => (asked++, Promise.reject(new SourceError('broken', 'x')))
    scanner.set('a', true)
    await settle(30)
    expect(asked).toBe(3)
    scanner.resume()
    await settle(10)
    expect(asked).toBe(3)
    warn.mockRestore()
  })

  it('only what was not seen in a WHOLE pass is gone', async () => {
    const a = new Fake('a', { songs: library(4), pageSize: 2 })
    const { library: l } = await world([a])
    l.scan('a', true)
    await settle(10)
    const gone = a.songs.pop()!
    let hold!: () => void
    a.scanning = async (cursor) => {
      if (cursor) await new Promise<void>((go) => (hold = go))
      return cursor ? { tracks: a.songs.slice(2) } : { tracks: a.songs.slice(0, 2), next: '2' }
    }
    l.scan('a', true)
    await settle()
    const there = () => l.recent(10).find((t) => t.title === gone.title)!.offers[0].available
    expect(there()).toBe(true)
    hold()
    await settle()
    expect(there()).toBe(false)
  })
})
