/**
 * The app's end of the line to the fisherman (`pescador.py`), a program of the person's that runs on this same device and
 * does all the work. It serves this file, and writes in it where it is and how to start it again.
 */

const HOME = 'http://127.0.0.1:8765/la-llave'
const OFF = 'el pescador está apagado: prendelo de nuevo'
/** The same as in plugin.json: the app keeps this file as it was the day it was added, and that is how he finds out. */
const VERSION = '1.0.0'

/** @type {import('../sdk').Plugin} */
export default {
  async connect(context) {
    await ask(context, 'hello', { plugin: VERSION })
    return undefined
  },

  search: ({ text }, context) => ask(context, 'search', { q: text }),

  similar: ({ id, title, artists }, context) => ask(context, 'similar', { ...(id && { id }), title, artist: artists.join(' ') }),

  async getPlayable(id, context) {
    // It answers every second with how far it is, and as soon as the song is there.
    for (let song = await ask(context, `song/${id}`); !song.here; song = await ask(context, `song/${id}`))
      context.progress(song.got, song.total ?? undefined)
    const blob = await (await knock(context, `audio/${id}`)).blob()
    return { kind: 'blob', blob, mimeType: blob.type }
  },
}

/**
 * @param {import('../sdk').Context} context
 * @param {string} what
 * @param {Record<string, string>} [parameters]
 * @returns {Promise<any>}
 */
async function ask(context, what, parameters = {}) {
  const query = String(new URLSearchParams(parameters))
  return (await knock(context, query ? `${what}?${query}` : what)).json()
}

/**
 * @param {import('../sdk').Context} context
 * @param {string} what
 */
async function knock({ signal, fail }, what) {
  let response
  try {
    response = await fetch(`${HOME}/${what}`, { signal })
  } catch (e) {
    if (signal.aborted) throw e
    throw fail('offline', `nobody answers at ${new URL(HOME).origin}`, { words: OFF })
  }
  if (response.ok) return response
  const { code = 'broken', detail = `it answered ${response.status}`, words } = await response.json().catch(() => ({}))
  throw fail(code, detail, { words: words ?? undefined })
}
