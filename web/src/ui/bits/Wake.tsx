import { useSignal } from '@preact/signals'
import type { Booth } from '../../app/booth.ts'
import type { Source } from '../../app/library.ts'

/** Starts the program a source speaks for, an app of this same device. A link: only a tap on one may open another app. */
export function Wake({ booth, source, onAwake }: { booth: Booth; source: Source; onAwake?: () => void }) {
  const waiting = useSignal(false)
  return (
    <a
      class="pill"
      href={source.wake}
      onClick={() => {
        waiting.value = true
        void booth.wake(source.id).then(() => {
          waiting.value = false
          onAwake?.()
        })
      }}
    >
      {waiting.value ? 'Un segundo' : 'Prender'}
    </a>
  )
}
