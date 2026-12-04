import { videoDriverFor } from './videoDrivers'
import type { ColorMode } from './videoDriver'

/**
 * Encodes source frames with the standard's encoder (`composite.encode`) for the boards' video inputs, off the
 * firmware worker's real-time loop: the encoder's filters take tens of ms a frame. The firmware worker keeps one
 * request in flight and asks again with the latest frame, so frames that come faster than they encode are dropped.
 */

type WorkerScope = {
  onmessage: ((event: MessageEvent<EncoderRequest>) => void) | null
  postMessage: (message: EncoderReply, transfer?: Transferable[]) => void
}

/** Firmware worker → encoder: one RGBA raster (null: no source, mid grey). */
export type EncoderRequest = { type: 'encode'; driver: string; pixels: ArrayBuffer | null; colorMode: ColorMode }
/** Encoder → firmware worker: the frame's composite (Float32Array samples; null: the driver has no encoder). */
export type EncoderReply = { type: 'encoded'; colorMode: ColorMode; encoded: ArrayBuffer | null }

const scope = globalThis as unknown as WorkerScope

scope.onmessage = ({ data: { driver, pixels, colorMode } }) => {
  const frame = videoDriverFor(driver).composite?.encode(pixels ? new Uint8ClampedArray(pixels) : null, colorMode) ?? null
  scope.postMessage({ type: 'encoded', colorMode, encoded: frame ? frame.buffer as ArrayBuffer : null }, frame ? [frame.buffer as ArrayBuffer] : [])
}
