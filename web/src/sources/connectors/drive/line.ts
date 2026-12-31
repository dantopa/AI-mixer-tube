/**
 * What the app and its bridge page say to each other.
 *
 * The app's page is isolated so that the beat network can use several cores, and an isolated page can neither talk to
 * Google's login window nor show Google's file chooser. So both live in a page of ours without isolation (`connect.html`),
 * and the two pages of the same site talk over a BroadcastChannel whose name only they know.
 */
export type ToBridge =
  | { type: 'ask'; want: 'token' | 'songs'; clientId: string; apiKey: string; appId: string; account?: string }
  /** Got it: the page may close itself. */
  | { type: 'thanks' }

export type FromBridge =
  /**
   * Said when it opens and every so often after: that is how the app knows that nobody closed the window. [away]: the
   * person is in Google's own window, where typing a password and finding the other phone may take its time.
   */
  | { type: 'here'; away: boolean }
  | { type: 'token'; token: string; expiresInSec: number }
  | { type: 'songs'; files: PickedFile[] }
  | { type: 'gave-up'; why: 'closed' | 'denied' | 'failed'; detail?: string }

/** A file chosen in Google's dialog, with the fields of it that matter. */
export interface PickedFile {
  id: string
  name: string
  mimeType: string
  sizeBytes?: number
  /** Some files shared by link can only be opened together with this. */
  resourceKey?: string
}

export const channelName = (nonce: string) => `drive-${nonce}`
export const HERE_EVERY_MS = 1000
/** So many beats without a sign of life, and the window is taken for closed. Browsers slow down pages nobody is looking at. */
export const LOST_AFTER = { here: 8, away: 900 }

/** The files the person chooses, and not one more. */
export const SCOPE = 'https://www.googleapis.com/auth/drive.file'
