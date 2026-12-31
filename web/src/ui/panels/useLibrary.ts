import { useSignal } from '@preact/signals'
import { useEffect } from 'preact/hooks'
import type { Library } from '../../app/library.ts'

/** Draws again whenever anything the library answers has changed. */
export function useLibrary(library: Library): Library {
  const changes = useSignal(0)
  void changes.value
  useEffect(() => library.onChange(() => changes.value++), [library])
  return library
}
