import type { Catalogue } from '../catalogue/catalogue.ts'
import type { Recording, RecordingId } from '../catalogue/model.ts'
import { asSourceError } from '../errors.ts'
import { matchTrack } from '../mapping/match.ts'
import { parseTitle } from '../mapping/versions.ts'
import { coverOf, type MetadataClient, type MetadataQuestion } from './client.ts'

const AGAIN_AFTER_MS = 30 * 24 * 3600_000
const WAIT_MS = 60_000
/** Beyond this the oldest wishes are forgotten: whatever is on the screen will be wished for again. */
const MOST = 500

/**
 * Finds the official names of what is on the screen, one recording at a time and in no hurry. The answer goes through the
 * same matching as any source: what it is not sure about is left as it was.
 */
export class Enricher {
  private readonly catalogue: Catalogue
  private readonly client: Pick<MetadataClient, 'find'>
  private readonly now: () => number
  private readonly waitMs: number
  /** The last one wanted is the first one asked for: it is what the person is looking at now. */
  private readonly wanted = new Set<RecordingId>()
  private working = false
  onChange: () => void = () => {}

  constructor(catalogue: Catalogue, client: Pick<MetadataClient, 'find'>, now: () => number = Date.now, waitMs = WAIT_MS) {
    this.catalogue = catalogue
    this.client = client
    this.now = now
    this.waitMs = waitMs
  }

  want(r: Recording): void {
    if (r.origin !== 'source' || (r.askedAt && this.now() - r.askedAt < AGAIN_AFTER_MS)) return
    this.wanted.delete(r.id)
    this.wanted.add(r.id)
    if (this.wanted.size > MOST) this.wanted.delete(this.wanted.values().next().value!)
    if (!this.working) void this.work()
  }

  private async work(): Promise<void> {
    this.working = true
    for (let id = [...this.wanted].at(-1); id; id = [...this.wanted].at(-1)) {
      this.wanted.delete(id)
      const r = this.catalogue.recording(id)
      if (!r) continue
      try {
        if (await this.improve(r)) this.onChange()
      } catch (e) {
        // Busy, out of reach, or not there at all: a song nobody knows is an answer, not a failure. This one is asked for
        // again when it is next on the screen.
        await new Promise((go) => setTimeout(go, asSourceError(e).retryAfterMs ?? this.waitMs))
      }
    }
    this.working = false
  }

  private async improve(r: Recording): Promise<boolean> {
    const title = r.version.label ? `${r.title} (${r.version.label})` : r.title
    const artists = this.catalogue.names(r)
    const question: MetadataQuestion | null = r.mbid
      ? { mbid: r.mbid }
      : r.isrcs[0]
        ? { isrc: r.isrcs[0] }
        : artists[0]
          ? { artist: artists[0], title }
          : null
    const found = question ? await this.client.find(question) : []
    this.catalogue.asked(r, this.now())
    const known = found.map((f) => {
      const { song, version } = parseTitle(f.title, f.disambiguation)
      return {
        id: f.mbid as RecordingId,
        title: song,
        version,
        artists: f.artists.map((a) => a.name),
        durationSec: f.durationSec,
        isrcs: f.isrcs,
        mbid: f.mbid,
      }
    })
    const decision = matchTrack(
      { id: r.id, title, artists, durationSec: r.durationSec, isrc: r.isrcs[0], mbid: r.mbid, playable: true },
      known,
    )
    if (decision.kind !== 'same') return false
    const f = found.find((x) => x.mbid === (decision.recordingId as string))!
    const k = known.find((x) => x.mbid === f.mbid)!
    this.catalogue.official(r, {
      ...f,
      title: k.title,
      version: k.version,
      album: f.album && { ...f.album, artworkUrl: coverOf(f.album.mbid) },
    })
    return true
  }
}
