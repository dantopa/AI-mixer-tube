import { speaksOurContract } from '../contract.ts'
import { isAtHome, originOf } from './hosts.ts'
import { PluginRefused } from './refused.ts'
import { tidy } from './tidy.ts'
import { WORDS } from './words.ts'

/** `plugin.json`: what the author says about the plugin, and all it asks for. */
export interface PluginManifest {
  id: string
  name: string
  version: string
  /** Version of the contract it was written for. */
  apiVersion: string
  /** One line for somebody who has never heard of it. */
  blurb?: string
  /** Its code: one JavaScript file without imports, its path given from where the manifest is. */
  code: string
  capabilities: PluginCapabilities
  /** Addresses it always needs. The person's own server is not here: it is a setting. */
  hosts: string[]
  settings: PluginSetting[]
  /** It speaks for a program of this very device, an app: the address that starts it, when it does not answer. */
  wake?: string
}

export interface PluginCapabilities {
  search: boolean
  links: boolean
  similar: boolean
  libraryScan: boolean
  /** It asks; the person grants it, or not, when installing. */
  canMix: boolean
  mixWith: 'any' | 'same-source'
  keep: 'nothing' | 'session' | 'forever'
}

export interface PluginSetting {
  key: string
  label: string
  /** Shown as a password box. */
  secret: boolean
  required: boolean
  /** It is the address of a server: once typed, the plugin may talk to it. */
  address: boolean
  placeholder?: string
}

const MOST_HOSTS = 10
const MOST_SETTINGS = 10

/** Checks a manifest field by field; whatever it does not know is left out. */
export function readManifest(data: unknown): PluginManifest {
  const m = fields(data)
  if (!m) throw new PluginRefused(WORDS.notAPlugin)
  const id = text(m, 'id', 40)
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw wrong('id')
  const apiVersion = text(m, 'apiVersion', 10)
  if (!speaksOurContract(apiVersion)) throw new PluginRefused(WORDS.otherVersion)

  const can = fields(m.capabilities)
  if (!can) throw wrong('capabilities')
  const flag = (key: string) => {
    if (can[key] !== undefined && typeof can[key] !== 'boolean') throw wrong(`capabilities.${key}`)
    return can[key] === true
  }
  const capabilities: PluginCapabilities = {
    search: flag('search'),
    links: flag('links'),
    similar: flag('similar'),
    libraryScan: flag('libraryScan'),
    canMix: flag('canMix'),
    mixWith: oneOf(can.mixWith ?? 'any', ['any', 'same-source'], 'capabilities.mixWith'),
    keep: oneOf(can.keep ?? 'session', ['nothing', 'session', 'forever'], 'capabilities.keep'),
  }
  if (!capabilities.search && !capabilities.libraryScan) throw new PluginRefused(WORDS.useless)

  const code = text(m, 'code', 200)
  if (!/^[\w-][\w./-]*\.m?js$/.test(code)) throw wrong('code')

  const hosts = list(m, 'hosts', MOST_HOSTS).map((h) => {
    const origin = typeof h === 'string' ? originOf(h) : null
    if (!origin) throw new PluginRefused(WORDS.badHost(String(h).slice(0, 80)))
    return origin
  })

  const settings = list(m, 'settings', MOST_SETTINGS).map((s, i): PluginSetting => {
    const f = fields(s)
    if (!f) throw wrong(`settings[${i}]`)
    const key = text(f, 'key', 40)
    return {
      key,
      label: text(f, 'label', 80),
      secret: f.secret === true,
      required: f.required === true,
      address: f.address === true,
      ...(f.placeholder !== undefined && { placeholder: text(f, 'placeholder', 80) }),
    }
  })
  if (new Set(settings.map((s) => s.key)).size !== settings.length) throw wrong('settings')

  // An app's own address, which no page nor any other program answers to. The person is who opens it, with a tap.
  const wake = m.wake === undefined ? undefined : text(m, 'wake', 80)
  if (wake !== undefined && !(/^[a-z]+-[a-z-]+:\/\/[a-z/-]+$/.test(wake) && !wake.startsWith('android-app:') && hosts.some(isAtHome)))
    throw wrong('wake')

  return {
    id,
    name: text(m, 'name', 60),
    version: text(m, 'version', 20),
    apiVersion,
    ...(m.blurb !== undefined && { blurb: text(m, 'blurb', 200) }),
    code,
    capabilities,
    hosts: [...new Set(hosts)],
    settings,
    ...(wake && { wake }),
  }
}

const wrong = (field: string) => new PluginRefused(WORDS.malformed(field))

function fields(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function text(from: Record<string, unknown>, key: string, longest: number): string {
  const v = from[key]
  const clean = typeof v === 'string' ? tidy(v) : ''
  if (clean === '' || clean.length > longest) throw wrong(key)
  return clean
}

function list(from: Record<string, unknown>, key: string, longest: number): unknown[] {
  const v = from[key] ?? []
  if (!Array.isArray(v) || v.length > longest) throw wrong(key)
  return v
}

function oneOf<T extends string>(v: unknown, options: readonly T[], field: string): T {
  const found = options.find((o) => o === v)
  if (!found) throw wrong(field)
  return found
}
