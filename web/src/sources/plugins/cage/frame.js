// The only script of the frame. It starts the worker where the plugin lives and never runs any of its code: a frame can
// open a WebRTC connection, or navigate away with data in the address, and no policy stops either. A worker has neither.
addEventListener(
  'message',
  ({ data, ports }) => {
    globalThis.cage = new Worker(URL.createObjectURL(new Blob([data], { type: 'text/javascript' })))
    globalThis.cage.postMessage(null, ports)
  },
  { once: true },
)
