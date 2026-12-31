/**
 * Where the catalogue is written down. It is not a cache: it holds what the person corrected and chose, so unlike the
 * engine's drawers it says so when something could not be saved.
 */
export const TABLES = [
  'artists',
  'albums',
  'recordings',
  'links',
  'measures',
  'choices',
  'scans',
  'settings',
  'plugins',
  'files',
  'covers',
] as const
export type Table = (typeof TABLES)[number]

export interface Store {
  all<T>(table: Table): Promise<[key: string, value: T][]>
  get<T>(table: Table, key: string): Promise<T | undefined>
  /** Returns at once: writes are gathered and go to disk together a moment later. */
  put(table: Table, key: string, value: unknown): void
  remove(table: Table, key: string): void
  /** Resolves once everything written so far is on disk, or has failed. */
  flush(): Promise<void>
  /** What could not be saved, the last time something could not; null while all is well. */
  readonly failure: Error | null
  onFailure: ((e: Error) => void) | null
}

type Change = { table: Table; key: string; value: unknown; gone: boolean }

/** Writes wait this long for company: a scan writes hundreds of songs, and one transaction is far cheaper than many. */
const GATHER_MS = 50

abstract class Gathering implements Store {
  failure: Error | null = null
  onFailure: ((e: Error) => void) | null = null
  /** The last word on each entry: only that one is worth writing. */
  private pending = new Map<string, Change>()
  private work: Promise<void> = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | undefined

  abstract all<T>(table: Table): Promise<[string, T][]>
  protected abstract read<T>(table: Table, key: string): Promise<T | undefined>
  protected abstract write(changes: Change[]): Promise<void>

  async get<T>(table: Table, key: string): Promise<T | undefined> {
    const waiting = this.pending.get(`${table}/${key}`)
    if (waiting) return waiting.gone ? undefined : (waiting.value as T)
    await this.work
    return this.read(table, key)
  }

  put(table: Table, key: string, value: unknown): void {
    this.change({ table, key, value, gone: false })
  }

  remove(table: Table, key: string): void {
    this.change({ table, key, value: undefined, gone: true })
  }

  flush(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    const changes = [...this.pending.values()]
    this.pending = new Map()
    if (changes.length === 0) return this.work
    this.work = this.work.then(async () => {
      try {
        await this.write(changes)
        this.failure = null
      } catch (e) {
        this.failure = e instanceof Error ? e : new Error(String(e))
        this.onFailure?.(this.failure)
      }
    })
    return this.work
  }

  private change(c: Change): void {
    this.pending.set(`${c.table}/${c.key}`, c)
    this.timer ??= setTimeout(() => void this.flush(), GATHER_MS)
  }
}

export class MemoryStore extends Gathering {
  private readonly tables: Record<Table, Map<string, unknown>> = Object.fromEntries(TABLES.map((t) => [t, new Map()])) as never

  async all<T>(table: Table): Promise<[string, T][]> {
    // Copies, as a real disk would give: nobody can change what is stored by holding on to it.
    return [...this.tables[table]].map(([k, v]) => [k, structuredClone(v) as T])
  }

  protected async read<T>(table: Table, key: string): Promise<T | undefined> {
    return structuredClone(this.tables[table].get(key)) as T | undefined
  }

  protected async write(changes: Change[]): Promise<void> {
    for (const { table, key, value, gone } of changes) {
      if (gone) this.tables[table].delete(key)
      else this.tables[table].set(key, structuredClone(value))
    }
  }
}

const VERSION = 1

export class IndexedStore extends Gathering {
  private readonly name: string
  private database: Promise<IDBDatabase> | null = null

  constructor(name: string) {
    super()
    this.name = name
  }

  all<T>(table: Table): Promise<[string, T][]> {
    return this.within(table, 'readonly', async (stores) => {
      const [keys, values] = await Promise.all([done(stores(table).getAllKeys()), done(stores(table).getAll())])
      return keys.map((k, i) => [String(k), values[i] as T])
    })
  }

  protected read<T>(table: Table, key: string): Promise<T | undefined> {
    return this.within(table, 'readonly', (stores) => done(stores(table).get(key) as IDBRequest<T | undefined>))
  }

  protected write(changes: Change[]): Promise<void> {
    return this.within([...new Set(changes.map((c) => c.table))], 'readwrite', async (stores) => {
      for (const { table, key, value, gone } of changes) {
        if (gone) stores(table).delete(key)
        else stores(table).put(value, key)
      }
    })
  }

  /** Runs [f] in one transaction, and once more on a new connection if the browser had dropped the old one (phones do). */
  private async within<R>(
    tables: Table | Table[],
    mode: IDBTransactionMode,
    f: (stores: (t: Table) => IDBObjectStore) => Promise<R>,
  ): Promise<R> {
    for (let again = false; ; again = true) {
      try {
        const db = await (this.database ??= this.open())
        const transaction = db.transaction(tables, mode)
        const finished = new Promise<void>((resolve, reject) => {
          transaction.oncomplete = () => resolve()
          transaction.onabort = () => reject(transaction.error ?? new Error('The browser gave up on the transaction'))
        })
        const [result] = await Promise.all([f((t) => transaction.objectStore(t)), finished])
        return result
      } catch (e) {
        const dropped = e instanceof DOMException && (e.name === 'InvalidStateError' || e.name === 'UnknownError')
        if (again || !dropped) throw e
        this.database = null
      }
    }
  }

  private open(): Promise<IDBDatabase> {
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(this.name, VERSION)
      request.onupgradeneeded = () => {
        for (const t of TABLES) if (!request.result.objectStoreNames.contains(t)) request.result.createObjectStore(t)
      }
      request.onsuccess = () => {
        // Another tab with a newer version of the app must not wait for this one.
        request.result.onversionchange = () => request.result.close()
        resolve(request.result)
      }
      request.onerror = () => reject(request.error)
    })
    opening.catch(() => (this.database = null))
    return opening
  }
}

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
