import { nameOf } from '../net/download.ts'
import type { Store } from '../storage/store.ts'

const SIDE = 480
const OURS = 'cover:'

/**
 * Covers found inside files. They are made small once and kept beside the catalogue; everywhere else they go by a name
 * ("cover:…") that this turns into an address an <img> understands.
 */
export class Covers {
  private readonly store: Store
  /** Addresses last as long as the page. Null: being read, or gone. */
  private readonly addresses = new Map<string, string | null>()
  onChange: () => void = () => {}

  constructor(store: Store) {
    this.store = store
  }

  async add(picture: Blob): Promise<string> {
    const small = await shrink(picture)
    const name = await nameOf(await small.arrayBuffer())
    if (!this.addresses.get(name)) {
      this.store.put('covers', name, small)
      this.addresses.set(name, URL.createObjectURL(small))
    }
    return OURS + name
  }

  /** The address of a cover, whoever's it is. One of ours that is still on disk gives nothing now, and `onChange` later. */
  url(ref: string | undefined): string | undefined {
    if (!ref?.startsWith(OURS)) return ref
    const name = ref.slice(OURS.length)
    const known = this.addresses.get(name)
    if (known === undefined) {
      this.addresses.set(name, null)
      void this.store.get<Blob>('covers', name).then(
        (blob) => {
          if (!blob) return
          this.addresses.set(name, URL.createObjectURL(blob))
          this.onChange()
        },
        () => {},
      )
    }
    return known ?? undefined
  }
}

/** A cover in a file is often 3000 pixels wide and weighs more than the phone's screen needs a hundred times over. */
async function shrink(picture: Blob): Promise<Blob> {
  if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') return picture
  const image = await createImageBitmap(picture)
  const scale = Math.min(1, SIDE / Math.max(image.width, image.height))
  const canvas = new OffscreenCanvas(Math.round(image.width * scale), Math.round(image.height * scale))
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  image.close()
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 })
}
