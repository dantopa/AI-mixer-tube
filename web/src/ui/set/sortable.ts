import type { RefObject } from 'preact'
import { useEffect, useRef } from 'preact/hooks'

/**
 * Lets the rows of a list be dragged by their handle, or moved with the arrow keys on it. While dragging, the row follows
 * the finger, the others stay still, and a line shows where it would land; it moves once, on release.
 *
 * Rows carry `data-id`; those without `data-loose` cannot be moved, nor can anything be dropped above them.
 */
export function useSortable(list: RefObject<HTMLElement | null>, onMove: (id: string, to: number) => void): void {
  const move = useRef(onMove)
  move.current = onMove
  useEffect(() => {
    const root = list.current
    if (!root) return
    const still = matchMedia('(prefers-reduced-motion: reduce)')
    const rows = () => [...root.querySelectorAll<HTMLElement>(':scope > [data-id]')]
    let drag: {
      row: HTMLElement
      pointer: number
      startY: number
      startScroll: number
      y: number
      to: number
      frame: number
      last: number
    } | null = null

    const grip = (e: Event) => (e.target as Element).closest<HTMLElement>('[data-grip]')
    const scroller = document.scrollingElement!

    const place = () => {
      if (!drag) return
      const all = rows()
      const first = all.findIndex((r) => r.hasAttribute('data-loose'))
      const from = all.indexOf(drag.row)
      const line = drag.y + scrollY
      let to = all.length
      for (let i = first; i < all.length; i++) {
        const r = all[i].getBoundingClientRect()
        const top = (all[i] === drag.row ? r.top - shift() : r.top) + scrollY
        if (line < top + r.height / 2) {
          to = i
          break
        }
      }
      drag.to = to > from ? to - 1 : to
      const before = all[to] ?? null
      const edge = before
        ? before.getBoundingClientRect().top - (before === drag.row ? shift() : 0)
        : all[all.length - 1].getBoundingClientRect().bottom - (all[all.length - 1] === drag.row ? shift() : 0)
      root.style.setProperty('--drop', `${edge - root.getBoundingClientRect().top}px`)
      root.toggleAttribute('data-drop', drag.to !== from)
    }
    const shift = () => (drag ? drag.y - drag.startY + scrollY - drag.startScroll : 0)
    const follow = (time: number) => {
      if (!drag) return
      const dt = Math.min(50, time - drag.last)
      drag.last = time
      const zone = Math.min(110, innerHeight / 4)
      const over = drag.y < zone ? drag.y - zone : drag.y > innerHeight - zone ? drag.y - innerHeight + zone : 0
      if (over) scroller.scrollTop += (over / zone) * dt * 0.9
      drag.row.style.translate = `0 ${shift()}px`
      place()
      drag.frame = requestAnimationFrame(follow)
    }
    const end = (drop: boolean) => {
      if (!drag) return
      const { row, to } = drag
      cancelAnimationFrame(drag.frame)
      const from = rows().indexOf(row)
      const was = row.getBoundingClientRect().top
      drag = null
      row.style.translate = ''
      row.removeAttribute('data-dragging')
      root.removeAttribute('data-drop')
      document.documentElement.classList.remove('dragging')
      if (drop && to !== from) move.current(row.dataset.id!, to)
      if (!still.matches)
        requestAnimationFrame(() =>
          row.animate(
            [
              { translate: `0 ${was - row.getBoundingClientRect().top}px`, zIndex: 2 },
              { translate: '0 0', zIndex: 2 },
            ],
            { duration: 180, easing: 'cubic-bezier(.2,.8,.3,1)' },
          ),
        )
    }

    const down = (e: PointerEvent) => {
      const handle = grip(e)
      const row = handle?.closest<HTMLElement>('[data-loose]')
      if (!handle || !row || drag || e.button !== 0) return
      e.preventDefault()
      handle.setPointerCapture(e.pointerId)
      row.setAttribute('data-dragging', '')
      document.documentElement.classList.add('dragging')
      drag = {
        row,
        pointer: e.pointerId,
        startY: e.clientY,
        startScroll: scrollY,
        y: e.clientY,
        to: rows().indexOf(row),
        frame: 0,
        last: performance.now(),
      }
      drag.frame = requestAnimationFrame(follow)
    }
    const track = (e: PointerEvent) => {
      if (drag?.pointer === e.pointerId) drag.y = e.clientY
    }
    const up = (e: PointerEvent) => {
      if (drag?.pointer !== e.pointerId) return
      // A quick flick can end before the next frame has looked at where it went.
      drag.row.style.translate = `0 ${shift()}px`
      place()
      end(e.type === 'pointerup' && drag.row.hasAttribute('data-loose'))
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drag) {
        e.preventDefault()
        return end(false)
      }
      const handle = grip(e)
      const row = handle?.closest<HTMLElement>('[data-loose]')
      const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
      if (!handle || !row || !step) return
      e.preventDefault()
      const all = rows()
      const to = all.indexOf(row) + step
      if (to < all.findIndex((r) => r.hasAttribute('data-loose')) || to >= all.length) return
      move.current(row.dataset.id!, to)
      requestAnimationFrame(() => {
        handle.focus({ preventScroll: true })
        row.scrollIntoView({ block: 'nearest' })
      })
    }
    root.addEventListener('pointerdown', down)
    // On the window, not on the list: when a song's turn comes while it is being held, its handle goes away, and the finger
    // may be lifted anywhere.
    addEventListener('pointermove', track)
    addEventListener('pointerup', up)
    addEventListener('pointercancel', up)
    addEventListener('keydown', key)
    return () => {
      root.removeEventListener('pointerdown', down)
      removeEventListener('pointermove', track)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', up)
      removeEventListener('keydown', key)
      if (drag) cancelAnimationFrame(drag.frame)
    }
  }, [])
}

/** Rows that end up somewhere else travel there instead of jumping. Call it on every render of the list. */
export function useTravel(list: RefObject<HTMLElement | null>, order: string): void {
  const was = useRef(new Map<string, number>())
  const seen = useRef(order)
  useEffect(() => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>(':scope > [data-id]') ?? [])]
    const moved = seen.current !== order && !matchMedia('(prefers-reduced-motion: reduce)').matches
    seen.current = order
    const now = new Map(rows.map((r) => [r.dataset.id!, r.offsetTop]))
    if (moved) {
      for (const r of rows) {
        const from = was.current.get(r.dataset.id!)
        const by = from === undefined ? 0 : from - r.offsetTop
        if (by !== 0) r.animate([{ translate: `0 ${by}px` }, { translate: '0 0' }], { duration: 420, easing: 'cubic-bezier(.2,.8,.2,1)' })
      }
    }
    was.current = now
  })
}
