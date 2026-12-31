/**
 * A drawer of things kept between visits, by name (IndexedDB). Losing it must never break the app (private windows, a full
 * phone, cleared data): reads answer `undefined` and writes are dropped when the browser refuses.
 */
export class Drawer<T> {
  private readonly name: string

  constructor(name: string) {
    this.name = name
  }

  async get(key: string): Promise<T | undefined> {
    return this.run<T | undefined>('readonly', (s) => s.get(key) as IDBRequest<T | undefined>)
  }

  async put(key: string, value: T): Promise<void> {
    await this.run('readwrite', (s) => s.put(value, key))
  }

  async remove(key: string): Promise<void> {
    await this.run('readwrite', (s) => s.delete(key))
  }

  private async run<R>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<R>): Promise<R | undefined> {
    try {
      const db = await open()
      return await new Promise<R>((resolve, reject) => {
        const request = f(db.transaction(this.name, mode).objectStore(this.name))
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    } catch {
      return undefined
    }
  }
}

const DRAWERS = ['analyses', 'desk']
let database: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('bagracho', 1)
    request.onupgradeneeded = () => {
      for (const name of DRAWERS) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  database.catch(() => (database = null))
  return database
}
