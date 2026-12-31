import type { ComponentChildren } from 'preact'
import { useEffect, useId, useRef } from 'preact/hooks'
import { Icon } from './Icon.tsx'

/** A panel over the app: it comes up from the bottom on a phone and sits in the middle on a bigger screen. */
export function Sheet({
  title,
  onClose,
  children,
  wide,
}: {
  title: string
  onClose: () => void
  children: ComponentChildren
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const dialog = ref.current!
    const opener = document.activeElement
    dialog.showModal()
    const stopWatching = 'closedBy' in HTMLDialogElement.prototype ? undefined : watchOutside(dialog)
    return () => {
      stopWatching?.()
      // A sheet that goes away by itself, after a button that did its job, is gone without having been closed, and the
      // browser leaves the focus nowhere.
      if (opener instanceof HTMLElement && opener.isConnected && document.activeElement === document.body)
        opener.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog ref={ref} class={wide ? 'sheet wide' : 'sheet'} aria-labelledby={id} onClose={onClose} {...{ closedby: 'any' }}>
      <header class="sheet-head">
        <h1 id={id}>{title}</h1>
        <button type="button" class="round quiet" aria-label="Cerrar" onClick={() => ref.current!.close()}>
          <Icon name="close" />
        </button>
      </header>
      <div class="sheet-body">{children}</div>
    </dialog>
  )
}

/** Closes it by tapping outside, for browsers that do not do it by themselves yet (Safari before 27.3). */
function watchOutside(dialog: HTMLDialogElement): () => void {
  const outside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect()
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
  }
  let pressed = false
  const down = (e: PointerEvent) => (pressed = outside(e))
  const up = (e: PointerEvent) => {
    if (pressed && outside(e)) dialog.close()
  }
  dialog.addEventListener('pointerdown', down)
  dialog.addEventListener('pointerup', up)
  return () => {
    dialog.removeEventListener('pointerdown', down)
    dialog.removeEventListener('pointerup', up)
  }
}
