/**
 * Programs on this very device, and servers in the person's own network. Browsers ask the person before a page reaches
 * them, and a "no" stays said: from then on everything fails as if nobody were there.
 */

/** What the permission is called, newest name first. A browser knows some of them, or none. */
const NAMES = ['loopback-network', 'local-network', 'local-network-access']

/** For the frame a plugin lives in: without this it may not even ask. */
export const MAY_ASK = NAMES.map((name) => `${name} *`).join('; ')

/** Whether the person said no. */
export async function homeIsClosed(): Promise<boolean> {
  const ask = async (name: string) => (await navigator.permissions.query({ name: name as PermissionName })).state
  const answers = (await Promise.allSettled(NAMES.map(ask))).flatMap((a) => (a.status === 'fulfilled' ? [a.value] : []))
  return answers.includes('denied') && !answers.includes('granted')
}
