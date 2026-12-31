declare global {
  interface Window {
    /**
     * A page that embeds the app, in a frame where downloads are refused, can hand files over its own way by defining this
     * before the app starts. It rejects when the person says no.
     */
    giveFile?: (file: File) => Promise<void>
  }
}

/** Hands a file to the person as a download. */
export async function give(file: File): Promise<void> {
  if (window.giveFile) return window.giveFile(file)
  const url = URL.createObjectURL(file)
  const link = Object.assign(document.createElement('a'), { href: url, download: file.name })
  document.body.append(link)
  link.click()
  link.remove()
  // The browser starts reading it a moment later; an hour-long set takes a while to copy.
  setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000)
}

/** Whether the system's own "send to" is there and takes this file. */
export const canSend = (file: File): boolean => !window.giveFile && navigator.canShare?.({ files: [file] }) === true
