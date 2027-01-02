import type { PluginOffer } from '../../app/library.ts'
import { withTimeout } from '../errors.ts'
import { homeIsClosed } from './home.ts'
import { isAtHome, originOf } from './hosts.ts'
import { readManifest, type PluginManifest } from './manifest.ts'
import { sha256 } from './pin.ts'
import { PluginRefused } from './refused.ts'
import { sentence, WORDS } from './words.ts'

/** Everything needed to run a plugin again, offline and exactly as it was approved. Plain data, to be stored as it is. */
export interface InstalledPlugin {
  address: string
  /** What the person read before saying yes. */
  offer: PluginOffer
  granted: { mix: boolean; settings: Record<string, string> }
  installedAt: number
  manifest: PluginManifest
  /** Origins it may talk to: the manifest's, and those of the addresses typed in its settings. */
  hosts: string[]
  /** Its code, kept here: the author changing the file changes nothing until the person installs it again. */
  code: string
  /** Of [code]: it only runs while it still is what was approved. */
  sha256: string
}

const TIME = 15_000
/** At home the browser asks the person first, and somebody has to read it. */
const TIME_AT_HOME = 60_000
const MANIFEST_SIZE = 64_000
const CODE_SIZE = 1_000_000

/** What was inspected during this visit, so that what gets installed is what was shown. */
const inspected = new Map<string, { manifest: PluginManifest; code: string; sha256: string }>()

/** Fetches a plugin and tells what it asks for. Nothing of it runs. Throws a `PluginRefused`, whose message is for the person. */
export async function inspectPlugin(address: string): Promise<PluginOffer> {
  const typed = address.trim()
  const from = locate(/^[a-z]+:\/\//i.test(typed) ? typed : `https://${typed}`)
  const file = await read(from, MANIFEST_SIZE, WORDS.notFound)
  const manifest = readManifest(parse(file.text))
  const { text: code } = await read(new URL(manifest.code, file.url).href, CODE_SIZE, WORDS.codeNotFound)
  inspected.set(from, { manifest, code, sha256: await sha256(code) })
  const { capabilities: can } = manifest
  return {
    address: from,
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    hosts: manifest.hosts,
    wantsToMix: can.canMix,
    can: [
      ...(can.search ? [WORDS.search] : []),
      ...(can.search && can.links ? [WORDS.links] : []),
      ...(can.similar ? [WORDS.similar] : []),
      ...(can.libraryScan ? [WORDS.scan] : []),
      ...(manifest.wake ? [WORDS.wake] : []),
    ],
    settings: manifest.settings.map(({ key, label, secret, required, placeholder }) => ({
      key,
      label,
      secret,
      required,
      ...(placeholder && { placeholder }),
    })),
  }
}

/** The person said yes. Checks what they typed and packs it all; the result is what `launchPlugin` takes. */
export function approvePlugin(offer: PluginOffer, granted: { mix: boolean; settings: Record<string, string> }): InstalledPlugin {
  const found = inspected.get(offer.address)
  if (!found) throw new PluginRefused(WORDS.forgotten)
  const { manifest } = found
  const settings: Record<string, string> = {}
  const hosts = new Set(manifest.hosts)
  for (const s of manifest.settings) {
    // A password may well start or end with a space; nothing else means to.
    const value = s.secret ? (granted.settings[s.key] ?? '') : (granted.settings[s.key] ?? '').trim()
    if (value === '') {
      if (s.required) throw new PluginRefused(WORDS.missing(s.label))
      continue
    }
    settings[s.key] = value
    if (!s.address) continue
    const complete = completed(value)
    const origin = originOf(complete, true)
    if (!origin) throw new PluginRefused(WORDS.badServer(value))
    settings[s.key] = complete
    hosts.add(origin)
  }
  if (globalThis.location && hosts.has(globalThis.location.origin)) throw new PluginRefused(WORDS.theAppItself)
  return {
    address: offer.address,
    offer,
    granted: { mix: manifest.capabilities.canMix && granted.mix, settings },
    installedAt: Date.now(),
    manifest,
    hosts: [...hosts],
    code: found.code,
    sha256: found.sha256,
  }
}

/** The manifest's address, given it or the folder it is in. */
function locate(address: string): string {
  if (!originOf(address)) throw new PluginRefused(WORDS.badAddress)
  const url = new URL(address)
  if (!url.pathname.endsWith('.json')) url.pathname = `${url.pathname.replace(/\/$/, '')}/plugin.json`
  return url.href
}

/** People write "musica.casa.ar" or "192.168.0.10:4533"; at home nobody has a certificate. */
function completed(address: string): string {
  if (/^https?:\/\//i.test(address)) return address
  const origin = originOf(`http://${address}`, true)
  return `${origin && isAtHome(origin) ? 'http' : 'https'}://${address}`
}

async function read(address: string, most: number, otherwise: string): Promise<{ text: string; url: string }> {
  const home = isAtHome(new URL(address).origin)
  let response: Response
  try {
    response = await fetch(address, {
      credentials: 'omit',
      cache: 'no-cache',
      referrerPolicy: 'no-referrer',
      signal: withTimeout(home ? TIME_AT_HOME : TIME),
    })
  } catch (e) {
    const why = !home ? WORDS.unreachable : (await homeIsClosed()) ? sentence(WORDS.closed) : WORDS.unreachableAtHome
    throw new PluginRefused(`${otherwise} ${why}`, { cause: e })
  }
  if (!response.ok || !originOf(response.url)) throw new PluginRefused(otherwise)
  const text = await response.text()
  if (text.length > most) throw new PluginRefused(WORDS.tooBig)
  return { text, url: response.url }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (e) {
    throw new PluginRefused(WORDS.notAPlugin, { cause: e })
  }
}
