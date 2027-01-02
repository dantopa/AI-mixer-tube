declare const __VERSION__: string

/** The app for Android says which one it is in the address it opens (`&app=`). Kept for as long as this window lives. */
const KEY = 'app'

export function noteApp(asked: URLSearchParams): void {
  const app = asked.get('app')
  if (app && /^[\w.-]{1,20}$/.test(app)) sessionStorage.setItem(KEY, app)
}

/** What is running, to be read aloud: "Página 1.2.0, app 1.0.2". */
export function versions(): string {
  const app = sessionStorage.getItem(KEY)
  return `Página ${__VERSION__}${app ? `, app ${app}` : ''}`
}
