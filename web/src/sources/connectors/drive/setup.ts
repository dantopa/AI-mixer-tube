import type { GoogleKeys } from './bridge.ts'

/**
 * The keys only the owner of the app can create (Google Cloud console: an OAuth client of type "web", and an API key for
 * the Picker). Neither is a secret: Google ties both to the address the app is served from.
 */
export function googleKeys(env: ImportMetaEnv = import.meta.env): GoogleKeys | null {
  const clientId: string | undefined = env.VITE_GOOGLE_CLIENT_ID
  const apiKey: string | undefined = env.VITE_GOOGLE_API_KEY
  if (!clientId || !apiKey) return null
  // A client id starts with the number of its project.
  return { clientId, apiKey, appId: env.VITE_GOOGLE_APP_ID || clientId.split('-')[0] }
}
