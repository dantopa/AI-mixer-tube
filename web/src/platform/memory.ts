/**
 * Lets go of big samples right now. A song takes a hundred megabytes as it comes out of the decoder, and the browser can
 * take minutes to notice that nobody needs them any more: on a phone, too late. Nothing may read them afterwards.
 */
export function giveBack(...samples: Float32Array<ArrayBuffer>[]): void {
  for (const x of samples) if (x.length > 0) x.buffer.transfer(0)
}
