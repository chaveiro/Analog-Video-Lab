import { useEffect, useState } from 'react'
import type { EncoderRequest } from '../video-driver/encoderWorker'
import type { ColorMode } from '../video-driver/videoDriver'

/** Subscribes a port to the page's source encoder under `id` (it gets every encoded frame; a new port replaces the
 *  id's previous one), or unsubscribes `id` (null). */
export type ConnectEncoder = (id: string, port: MessagePort | null) => void

/** The page's source encoder (encoderWorker.ts, made on first use): one request in flight, the latest frame waiting. */
function createSourceEncoder() {
  let worker: Worker | null = null
  let busy = false
  let waiting: { driver: string; pixels: Uint8ClampedArray | null; colorMode: ColorMode } | null = null
  const post = (request: EncoderRequest, transfer: Transferable[] = []) => {
    if (!worker) {
      worker = new Worker(new URL('../video-driver/encoderWorker.ts', import.meta.url), { type: 'module' })
      // The only reply: `EncoderDone`.
      worker.onmessage = () => {
        busy = false
        if (waiting) send(waiting)
      }
    }
    worker.postMessage(request, transfer)
  }
  const send = ({ driver, pixels, colorMode }: NonNullable<typeof waiting>) => {
    waiting = null
    busy = true
    const copy = pixels?.slice().buffer ?? null
    post({ type: 'encode', driver, pixels: copy, colorMode }, copy ? [copy] : [])
  }
  return {
    /** Encode the source frame `pixels` (null: no source) with `driver`'s encoder, for every subscriber. */
    encode: (driver: string, pixels: Uint8ClampedArray | null, colorMode: ColorMode) => {
      waiting = { driver, pixels, colorMode }
      if (!busy) send(waiting)
    },
    connect: ((id, port) => post(port ? { type: 'subscribe', id, port } : { type: 'unsubscribe', id }, port ? [port] : [])) as ConnectEncoder,
    terminate: () => {
      worker?.terminate()
      worker = null
      busy = false
      waiting = null
    },
  }
}

/**
 * The page's source encoder: the standard encoder's composite of the source is made once per source frame and sent to
 * the firmware worker (boards' video inputs) and the TV screens' render workers that subscribe to it.
 */
export function useSourceEncoder() {
  const [encoder] = useState(createSourceEncoder)
  useEffect(() => () => encoder.terminate(), [encoder])
  return encoder
}
