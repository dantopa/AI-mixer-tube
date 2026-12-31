/**
 * What the app can ask the backend, and what it answers. Types only.
 *
 *     GET /api/recordings?isrc=ARF040100001
 *     GET /api/recordings?mbid=189002e7-3285-4e2e-92a3-7f6c30d407a2
 *     GET /api/recordings?title=Muchacha triste&artist=Los Fantasmas del Caribe
 *
 * 200 with an [Answer]; an empty list means that MusicBrainz does not know it, which is worth remembering too.
 * Anything else comes with a [Refusal]. On 503, `Retry-After` says in how many seconds to try again.
 */
export interface Answer {
  /** In a search by names, the best first. Whether one of them is the same song is for the app to decide. */
  recordings: OfficialRecording[]
}

/** A recording in MusicBrainz: its central data only, which is in the public domain (CC0). */
export interface OfficialRecording {
  mbid: string
  title: string
  /** What tells it apart from others with the same title: "live, 2004-11-20: Buenos Aires". */
  disambiguation?: string
  artists: { mbid: string; name: string }[]
  durationSec?: number
  isrcs: string[]
  /** The one people would name, of all it came out on. Its cover: coverartarchive.org/release-group/<mbid>/front-500 */
  album?: {
    /** Release group: the album, not one of its pressings. */
    mbid: string
    title: string
    year?: number
  }
}

export interface Refusal {
  error:
    | 'bad-request'
    /** The owner of the app has not said whom MusicBrainz should write to. */
    | 'needs-setup'
    /** Too many waiting here, or MusicBrainz asked for a break. */
    | 'busy'
    /** MusicBrainz is not answering, or answers nonsense. */
    | 'unreachable'
    | 'not-found'
  detail: string
}
