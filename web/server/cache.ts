/** Where answers are kept. Memory for the tests; the database of the hosting in real life (see worker.ts). */
export interface Cache {
  get(key: string): Kept | undefined | Promise<Kept | undefined>
  put(key: string, kept: Kept): void | Promise<void>
}

export interface Kept {
  body: string
  /** Milliseconds since 1970: from then on it is as if it were not there. */
  until: number
}

export class MemoryCache implements Cache {
  private readonly kept = new Map<string, Kept>()

  get(key: string): Kept | undefined {
    return this.kept.get(key)
  }

  put(key: string, kept: Kept): void {
    this.kept.set(key, kept)
  }
}
