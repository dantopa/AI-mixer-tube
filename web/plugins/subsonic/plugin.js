/**
 * Songs from a server that speaks Subsonic (Navidrome, Gonic, Airsonic...). The example to start a plugin of your own from.
 * The API: https://opensubsonic.netlify.app/docs/
 *
 * The password never leaves this file: what travels is a token made from it, and only to the person's own server.
 */

/** Songs per page of a scan. */
const PAGE = 500
/** Side of a cover, pixels. */
const COVER = 300
/** Files every browser can open. The server is asked to turn anything else into MP3. */
const PLAYABLE = new Set(['mp3', 'flac', 'wav', 'm4a', 'mp4', 'aac', 'ogg', 'opus'])

/** Covers keep one token for as long as the plugin lives: a new address every time would make them load every time. */
let coverToken = ''

/** @type {import('../sdk').Plugin} */
export default {
  async connect(context) {
    await ask(context, 'ping')
    return { account: context.settings.user }
  },

  async search({ text, limit = 50, cursor }, context) {
    const from = Number(cursor ?? 0)
    const songs = await find(context, text, from, limit)
    return { tracks: songs.map((s) => track(s, context.settings)), ...(songs.length === limit && { next: String(from + limit) }) }
  },

  async scan(cursor, context) {
    const from = Number(cursor ?? 0)
    // Two quotation marks are how one asks for everything.
    const songs = await find(context, '""', from, PAGE)
    return { tracks: songs.map((s) => track(s, context.settings)), ...(songs.length === PAGE && { next: String(from + PAGE) }) }
  },

  async getPlayable(id, context) {
    const { song } = await ask(context, 'getSong', { id })
    // ALAC hides inside .m4a like AAC does, and only Safari opens it: being lossless is what gives it away.
    const asItIs = PLAYABLE.has(song.suffix) && !(song.suffix === 'm4a' && song.bitDepth > 0)
    if (!asItIs)
      return {
        kind: 'audio',
        url: address(context.settings, 'stream', { id, format: 'mp3', maxBitRate: 320 }),
        mimeType: 'audio/mpeg',
      }
    return {
      kind: 'audio',
      url: address(context.settings, 'stream', { id, format: 'raw' }),
      mimeType: song.contentType,
      sizeBytes: song.size,
    }
  },
}

/**
 * @param {import('../sdk').Context} context
 * @param {string} text
 * @param {number} from
 * @param {number} count
 * @returns {Promise<any[]>}
 */
async function find(context, text, from, count) {
  const { searchResult3: found } = await ask(context, 'search3', {
    query: text,
    songCount: count,
    songOffset: from,
    artistCount: 0,
    albumCount: 0,
  })
  // Some servers leave the list out when it is empty, and some send a lone song without a list.
  return [found?.song ?? []].flat()
}

/** @returns {import('../sdk').Track} */
function track(/** @type {any} */ s, /** @type {Readonly<Record<string, string>>} */ settings) {
  coverToken ||= credentials(settings)
  return {
    id: String(s.id),
    title: s.title,
    artists: s.artists?.length ? s.artists.map((/** @type {any} */ a) => a.name) : [s.artist].filter(Boolean),
    album: s.album,
    albumArtist: s.displayAlbumArtist || undefined,
    year: s.year,
    durationSec: s.duration,
    isrc: [s.isrc].flat()[0],
    mbid: s.musicBrainzId,
    bpm: s.bpm || undefined,
    artworkUrl: s.coverArt && `${base(settings)}/rest/getCoverArt?${coverToken}&id=${encodeURIComponent(s.coverArt)}&size=${COVER}`,
    sizeBytes: s.size,
    mimeType: s.contentType,
    playable: true,
  }
}

/**
 * @param {import('../sdk').Context} context
 * @param {string} method
 * @param {Record<string, string | number>} [parameters]
 * @returns {Promise<any>}
 */
async function ask({ settings, signal, fail }, method, parameters = {}) {
  const response = await fetch(address(settings, method, { ...parameters, f: 'json' }), { signal })
  if (response.status === 429) throw fail('rate-limited', method, { retryAfterMs: 1000 * Number(response.headers.get('retry-after') ?? 5) })
  if (response.status === 401 || response.status === 403) throw fail('unauthorised', `${method} answered ${response.status}`)
  if (!response.ok) throw fail('broken', `${method} answered ${response.status}`)
  const body = await response.json().catch(() => null)
  const answer = body?.['subsonic-response']
  if (!answer) throw fail('broken', 'that is not a Subsonic server')
  if (answer.status === 'ok') return answer
  const { code, message } = answer.error ?? {}
  // 40 to 44: who we are. 50: what we may do. 70: not found.
  const kind = (code >= 40 && code <= 44) || code === 50 ? 'unauthorised' : code === 70 ? 'unavailable' : 'broken'
  throw fail(kind, `${method}: ${code} ${message}`)
}

/**
 * @param {Readonly<Record<string, string>>} settings
 * @param {string} method
 * @param {Record<string, string | number>} parameters
 */
function address(settings, method, parameters) {
  const query = new URLSearchParams(Object.entries(parameters).map(([k, v]) => [k, String(v)]))
  return `${base(settings)}/rest/${method}?${credentials(settings)}&${query}`
}

/** The server's address, even when it was copied from the browser with the web player open. */
function base(/** @type {Readonly<Record<string, string>>} */ { server }) {
  const url = new URL(server)
  return url.origin + url.pathname.replace(/\/(app|rest)(\/.*)?$/, '').replace(/\/+$/, '')
}

/** Who we are, for one request: the password mixed with something random, never the password. */
function credentials(/** @type {Readonly<Record<string, string>>} */ { user, password }) {
  const salt = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')
  return String(new URLSearchParams({ u: user, t: md5(password + salt), s: salt, v: '1.16.1', c: 'Bagracho' }))
}

/** MD5 (RFC 1321) of a text, because the API asks for it and browsers, rightly, do not have it. */
function md5(/** @type {string} */ text) {
  const bytes = new TextEncoder().encode(text)
  const words = new Uint32Array((((bytes.length + 8) >> 6) + 1) * 16)
  bytes.forEach((b, i) => (words[i >> 2] |= b << ((i % 4) * 8)))
  words[bytes.length >> 2] |= 0x80 << ((bytes.length % 4) * 8)
  words[words.length - 2] = bytes.length * 8
  const turns = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]
  const state = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476])
  for (let block = 0; block < words.length; block += 16) {
    let [a, b, c, d] = state
    for (let i = 0; i < 64; i++) {
      const round = i >> 4
      const mixed = [(b & c) | (~b & d), (d & b) | (~d & c), b ^ c ^ d, c ^ (b | ~d)][round]
      const word = words[block + ([i, 5 * i + 1, 3 * i + 5, 7 * i][round] % 16)]
      const sum = (a + mixed + word + Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32)) | 0
      const turn = turns[round * 4 + (i % 4)]
      ;[a, d, c, b] = [d, c, b, (b + ((sum << turn) | (sum >>> (32 - turn)))) | 0]
    }
    state[0] += a
    state[1] += b
    state[2] += c
    state[3] += d
  }
  return Array.from(new Uint8Array(state.buffer), (b) => b.toString(16).padStart(2, '0')).join('')
}
