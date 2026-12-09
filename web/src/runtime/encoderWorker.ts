import { videoDriverFor } from '../drivers/video/videoDrivers'
import type { ColorMode } from '../drivers/video/videoDriver'

/**
 * The page's source encoder: encodes each source frame once with the standard's encoder (`composite.encode`, tens of
 * ms a frame) and sends the composite to every subscriber (the firmware worker for the boards' video inputs, the render
 * workers of the TV screens) over their own ports: no screen encodes it again. The UI keeps one request in flight
 * and asks again with the latest frame, so frames that come faster than they encode are dropped.
 */

type WorkerScope = {
  onmessage: ((event: MessageEvent<EncoderRequest>) => void) | null
  postMessage: (message: EncoderDone) => void
}

/** UI → encoder: encode one RGBA raster (null: no source, mid grey); add (or replace) / remove a subscriber's port. */
export type EncoderRequest =
  | { type: 'encode'; driver: string; pixels: ArrayBuffer | null; colorMode: ColorMode }
  | { type: 'subscribe'; id: string; port: MessagePort }
  | { type: 'unsubscribe'; id: string }
/** Encoder → UI: the request is done (the next one may be sent). */
export type EncoderDone = { type: 'done' }
/** Encoder → subscribers: one frame of the composite (Float32Array samples) of `driver`, made in `colorMode`. */
export type EncodedFrame = { type: 'encoded'; driver: string; colorMode: ColorMode; frame: ArrayBuffer }

const scope = globalThis as unknown as WorkerScope
const subscribers = new Map<string, MessagePort>()
/** The last frame: a new subscriber gets it at once. */
let last: EncodedFrame | null = null

scope.onmessage = ({ data: message }) => {
  if (message.type === 'subscribe') {
    subscribers.get(message.id)?.close()
    subscribers.set(message.id, message.port)
    if (last) message.port.postMessage(last)
    return
  }
  if (message.type === 'unsubscribe') {
    subscribers.get(message.id)?.close()
    subscribers.delete(message.id)
    return
  }
  const { driver, pixels, colorMode } = message
  const frame = videoDriverFor(driver).composite?.encode(pixels ? new Uint8ClampedArray(pixels) : null, colorMode)
  if (frame) {
    last = { type: 'encoded', driver, colorMode, frame: frame.buffer as ArrayBuffer }
    // Each subscriber gets a copy (structured clone): a few ms, against tens for encoding it again.
    for (const port of subscribers.values()) port.postMessage(last)
  }
  scope.postMessage({ type: 'done' })
}
