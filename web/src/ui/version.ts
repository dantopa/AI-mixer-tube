import { signal } from '@preact/signals'

declare const __VERSION__: string

/** The app for Android says which one it is in the address it opens (`&app=`). Kept for as long as this window lives. */
const KEY = 'app'
/** A signal: the page is already drawn when it reads what it was opened with. */
const app = signal(sessionStorage.getItem(KEY))

export function noteApp(asked: URLSearchParams): void {
  const said = asked.get('app')
  if (!said || !/^[\w.-]{1,20}$/.test(said)) return
  sessionStorage.setItem(KEY, said)
  app.value = said
}

/** What is running, to be read aloud: "Página 1.2.1, app 1.0.2". */
export function versions(): string {
  return `Página ${__VERSION__}${app.value ? `, app ${app.value}` : ''}`
}
