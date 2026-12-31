import type { VNode } from 'preact'
import { useState } from 'preact/hooks'

/**
 * A song's cover, 48 pixels wide. Many live in other people's servers, which can be down, or out of reach without a
 * connection: `instead` takes the place of one that does not come.
 *
 * It is never asked for with `crossorigin`: we only show it, and some servers (archive.org) refuse those who say so.
 */
export function Picture({ src, className, instead }: { src: string | undefined; className?: string; instead: VNode | null }) {
  const [missing, setMissing] = useState<string>()
  if (!src || src === missing) return instead
  return <img class={className} src={src} alt="" loading="lazy" decoding="async" width="48" height="48" onError={() => setMissing(src)} />
}
