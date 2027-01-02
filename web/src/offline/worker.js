// Keeps the app in the browser: after the first visit it opens at once and works without a connection.
// The build fills in the two lists (tools/offline.ts); music is never kept here.
const VERSION = '__VERSION__'
const FILES = ['__FILES__']
const SHELL = `app-${VERSION}`

/** What lets the beat network use several cores, for servers that cannot send it themselves. */
const ISOLATION = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' }

self.addEventListener('install', (event) => {
  // One by one: a phone that loses the signal halfway keeps what it already has for the next try.
  event.waitUntil(
    caches.open(SHELL).then(async (shell) => {
      for (const file of FILES) {
        if (await shell.match(file, { ignoreVary: true })) continue
        // Files with their fingerprint in the name never change: the one an older version kept will do, and so will the one
        // the page has just brought. The rest come from the server itself: the browser may still hold the ones of before.
        const lasting = /-[\w-]{8}\.\w+$/.test(file)
        const known = lasting && (await caches.match(file, { ignoreVary: true }))
        await (known ? shell.put(file, known) : shell.add(new Request(file, { cache: lasting ? 'default' : 'reload' })))
      }
    }),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith('app-') && n !== SHELL).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  )
})

// The page has just been opened and is not doing anything: it would rather be the new one.
self.addEventListener('message', ({ data }) => {
  if (data === 'now') self.skipWaiting()
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  const home = new URL(self.registration.scope)
  if (request.method !== 'GET' || url.origin !== home.origin || !url.pathname.startsWith(home.pathname)) return
  if (request.mode === 'navigate') {
    if (url.pathname === home.pathname || url.pathname === `${home.pathname}index.html`)
      event.respondWith(handed(url).then((done) => done ?? front(request)))
    return
  }
  if (url.pathname.startsWith(`${home.pathname}assets/`) || FILES.includes(`.${url.pathname.slice(home.pathname.length - 1)}`))
    event.respondWith(kept(request))
})

/** The page itself: the kept one, isolated. A newer build is noticed by the browser on its own and is ready next time. */
async function front(request) {
  const page = (await caches.match('./', { cacheName: SHELL, ignoreVary: true })) ?? (await fetch(request))
  return page.type === 'opaqueredirect' || page.redirected ? page : isolated(page)
}

/**
 * Something shared with the app from another one. A phone calls the window of the app to the front and loads the address in
 * it, which would stop the music. Instead, the page that is there hears about it, and the browser is told that there is
 * nothing to load ("204"), so it leaves everything as it was. Null when nobody takes it: then it is loaded after all.
 */
async function handed(url) {
  if (!/Android/.test(self.navigator.userAgent) || !['title', 'text', 'url'].some((name) => url.searchParams.has(name))) return null
  const ask = (page) =>
    new Promise((answer) => {
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = ({ data }) => answer(data === true)
      setTimeout(answer, 700, false)
      page.postMessage({ errand: url.href }, [port2])
    })
  const taken = await Promise.all((await self.clients.matchAll({ type: 'window' })).map(ask))
  return taken.includes(true) ? new Response(null, { status: 204 }) : null
}

/** The threads of an isolated page have to be isolated too, or the browser does not start them. */
function isolated(response) {
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(ISOLATION)) headers.set(name, value)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

async function kept(request) {
  // Some servers mark everything as depending on who asks (Vary: Origin): here it never does.
  const known = await caches.match(request, { ignoreSearch: true, ignoreVary: true })
  if (known) return isolated(known)
  const fresh = await fetch(request)
  if (fresh.ok && request.url.includes('/assets/')) {
    const shell = await caches.open(SHELL)
    await shell.put(request, fresh.clone())
  }
  return isolated(fresh)
}
