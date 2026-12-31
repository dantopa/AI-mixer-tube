/**
 * The one sample rate of the app. Music is decoded to it, analysed at half of it (exactly what the beat network wants) and
 * mixed at it; the browser converts to the device's own rate on the way out.
 */
export const SAMPLE_RATE = 44_100

/** A stereo recording in memory. */
export interface Pcm {
  left: Float32Array
  right: Float32Array
}
