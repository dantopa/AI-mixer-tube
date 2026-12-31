/**
 * The addresses a plugin may talk to, always as exact origins ("https://musica.casa.ar:4533"). They end up inside the
 * policy of its cage, so nothing that is not a plain host name gets through here.
 */

const PLAIN_NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/

/**
 * The origin of an address, or null when it cannot be let through. Plain http is only for a server the person typed
 * themselves ([own]), or for this very device: an author does not get to choose an unencrypted address for others.
 */
export function originOf(address: string, own = false): string | null {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return null
  }
  // No wildcards and no IPv6 literals: a policy cannot name them exactly. No "user:password@" either.
  if (!PLAIN_NAME.test(url.hostname) || url.username || url.password) return null
  if (url.protocol === 'https:') return url.origin
  return url.protocol === 'http:' && (own || isThisDevice(url.hostname)) ? url.origin : null
}

/** Whether [address] is on one of the approved origins. */
export function allows(hosts: readonly string[], address: string): boolean {
  const origin = originOf(address, true)
  return origin !== null && hosts.includes(origin)
}

/** In the person's own network: the browser asks them for permission before a page reaches it. */
export function isAtHome(origin: string): boolean {
  const { hostname } = new URL(origin)
  if (isThisDevice(hostname) || !hostname.includes('.')) return true
  if (/^\d+(\.\d+){3}$/.test(hostname)) return /^(10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\./.test(hostname)
  return /\.(local|lan|internal|home\.arpa)$/.test(hostname)
}

const isThisDevice = (hostname: string) => hostname === 'localhost' || hostname.endsWith('.localhost') || /^127(\.\d+){3}$/.test(hostname)
