import { CannotPlay, type DeckAudio, type Library, type Tune } from './library.ts'

/** Files in memory and nothing else: what the page runs on until the sources layer takes its place. */
export function looseFiles(): Library {
  const files = new Map<string, File>()
  const tunes = new Map<string, Tune>()
  const opened = new WeakMap<object, ArrayBuffer>()
  const nothing = () => Promise.reject(new CannotPlay('Todavía no', false))
  return {
    sources: () => [],
    onChange: () => () => {},
    tune: (id) => tunes.get(id),
    addFiles: async (list) => {
      const added = list.map((f) => {
        const id = `${f.name}|${f.size}`
        const [artist, title] = /^(.+?) - (.+)$/.exec(f.name.replace(/\.\w+$/, ''))?.slice(1) ?? ['', f.name.replace(/\.\w+$/, '')]
        const tune: Tune = { id, title, artist, offers: [{ source: 'files', name: 'Tus archivos', available: true, mixable: true }] }
        files.set(id, f)
        tunes.set(id, tune)
        return tune
      })
      return { tunes: added, refused: [] }
    },
    pick: nothing,
    search: async () => {},
    recent: () => [],
    connect: nothing,
    disconnect: nothing,
    setEnabled: () => {},
    setOrder: () => {},
    scan: () => {},
    choose: () => {},
    openForDeck: async (id) => {
      const file = files.get(id)
      if (!file) throw new CannotPlay('Ese archivo ya no está', false)
      const sealed = { audio: id, source: 'files' } as unknown as DeckAudio
      opened.set(sealed, await file.arrayBuffer())
      return sealed
    },
    unseal: (a) => opened.get(a)!,
    openToListen: async (id) => {
      const url = URL.createObjectURL(files.get(id)!)
      return { url, release: () => URL.revokeObjectURL(url) }
    },
    heard: () => {},
    inspectPlugin: nothing,
    installPlugin: nothing,
    removePlugin: nothing,
  }
}
