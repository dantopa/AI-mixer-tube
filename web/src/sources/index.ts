import { Catalogue } from './catalogue/catalogue.ts'
import { Covers } from './catalogue/covers.ts'
import { Scanner } from './catalogue/scanner.ts'
import { audius } from './connectors/audius/setup.ts'
import { Drive } from './connectors/drive/connector.ts'
import { googleKeys } from './connectors/drive/setup.ts'
import { LocalFiles } from './connectors/local/connector.ts'
import { Samples } from './connectors/sampler/connector.ts'
import type { SourceConnector } from './contract.ts'
import { SourceLibrary, type LibraryExtras } from './library.ts'
import { MetadataClient } from './metadata/client.ts'
import { Enricher } from './metadata/enricher.ts'
import type { InstalledPlugin } from './plugins/index.ts'
import { Registry } from './registry.ts'
import { Opener } from './resolve/opener.ts'
import { Keeper } from './storage/keeper.ts'
import { hasPrivateFiles, PrivateShelf, type Shelf } from './storage/shelf.ts'
import { IndexedStore, MemoryStore, type Store } from './storage/store.ts'
import type { Library } from '../app/library.ts'

export type { LibraryExtras } from './library.ts'

export interface LibraryOptions {
  /** Where the catalogue is written; by default, this browser. */
  store?: Store
  /** Folders for copies of songs; null where there is no place for files. */
  shelf?: (folder: string) => Shelf | null
  /** Replaces the sources the app comes with. */
  connectors?: (covers: Covers, store: Store, copies: Shelf | null) => Promise<SourceConnector[]>
  /** Address of our metadata service. Without one, names are the ones each source gives. */
  metadata?: string
  fetch?: typeof fetch
}

/**
 * Puts the sources layer together. This is the one place that knows which sources exist: adding one is adding it to
 * [builtIn], and nothing else in the app has to hear about it.
 */
export async function openLibrary(options: LibraryOptions = {}): Promise<Library & LibraryExtras> {
  const store = options.store ?? (await diskOrMemory())
  const files = options.shelf ? false : await hasPrivateFiles()
  const shelf = options.shelf ?? ((folder: string) => (files ? new PrivateShelf(folder) : null))
  const covers = new Covers(store)
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis)

  const [catalogue, registry, keeper, connectors, plugins] = await Promise.all([
    Catalogue.open(store),
    Registry.open(store),
    Keeper.open(shelf('kept')),
    (options.connectors ?? builtIn)(covers, store, shelf('mine')),
    store.all<InstalledPlugin>('plugins'),
  ])
  for (const c of connectors) registry.add(c)

  const metadata: string | undefined = options.metadata ?? import.meta.env.VITE_METADATA_URL
  const library = new SourceLibrary({
    store,
    catalogue,
    registry,
    covers,
    keeper,
    scanner: await Scanner.open(catalogue, registry, store),
    opener: new Opener(catalogue, registry, keeper, doFetch),
    enricher: metadata ? new Enricher(catalogue, new MetadataClient(metadata, doFetch)) : null,
  })
  // A plugin that does not start is not a reason for the app not to.
  for (const [id, installed] of plugins)
    await library.launch(installed).catch((e: unknown) => console.warn(`[sources] ${id} did not start: ${String(e)}`))
  return library
}

/** The person's own things first; what comes from outside, last. */
async function builtIn(covers: Covers, store: Store, copies: Shelf | null): Promise<SourceConnector[]> {
  const keepCover = (picture: Blob) => covers.add(picture)
  const [local, samples] = await Promise.all([
    LocalFiles.open({ store, copies, keepCover }),
    Samples.open(new URL('sampler/songs.json', document.baseURI).href, fetch),
  ])
  const all: SourceConnector[] = [local, new Drive({ keys: googleKeys(), keepCover }), ...(samples ? [samples] : []), audius()]
  // A copy of the app published where it cannot reach the network offers only what works there: VITE_SOURCES="local sampler".
  const offered: string[] | undefined = import.meta.env.VITE_SOURCES?.split(' ')
  return offered ? all.filter((c) => offered.includes(c.id)) : all
}

/** Some private windows have no database at all. Everything works there too, until the window is closed. */
async function diskOrMemory(): Promise<Store> {
  const disk = new IndexedStore('bagracho-catalogue')
  try {
    await disk.all('settings')
    return disk
  } catch (e) {
    console.warn(`[sources] nothing will be remembered: ${String(e)}`)
    return new MemoryStore()
  }
}
