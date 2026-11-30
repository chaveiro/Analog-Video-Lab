import { videoDriver } from './videoStandard'
import type { ColorMode, DisplayMode, PortStreams, SignalLayer } from './videoDriver'

/**
 * Renders one firmware output panel (encoded or decoded) on an OffscreenCanvas, off the UI thread.
 * Inputs: view settings and source pixels from the UI; mux timelines straight from the firmware
 * worker over a MessageChannel (they never pass through the UI thread).
 */

type WorkerScope = {
  onmessage: ((event: MessageEvent<RenderMessage>) => void) | null
  postMessage: (message: RenderLockMessage) => void
}

export type RenderView = {
  layer: Exclude<SignalLayer, 'original'>
  displayMode: DisplayMode
  colorMode: ColorMode
}

/** UI → render worker. */
export type RenderMessage =
  | { type: 'canvas'; canvas: OffscreenCanvas }
  | { type: 'channel'; port: MessagePort }
  | { type: 'source'; pixels: ArrayBuffer }
  | ({ type: 'view' } & RenderView)

/** Firmware worker → render worker (over the channel port). */
export type RenderPortsMessage = { type: 'ports'; ports: PortStreams }

/** Render worker → UI, when it changes: TV vertical lock (null in raw view, where no receiver is modelled). */
export type RenderLockMessage = { type: 'lock'; vertical: boolean | null }

const scope = globalThis as unknown as WorkerScope
let context: OffscreenCanvasRenderingContext2D | null = null
let pixels: Uint8ClampedArray | null = null
let view: RenderView | null = null
let ports: PortStreams | null = null
let scheduled = false
let lastVertical: boolean | null | undefined

// Messages only store the latest state; a draw that runs late renders the newest frame, never a backlog.
const scheduleDraw = () => {
  if (scheduled) return
  scheduled = true
  setTimeout(() => {
    scheduled = false
    if (!context || !view || !ports) return
    const vertical = videoDriver.drawFrame(context, view.layer, ports, pixels, view.displayMode, view.colorMode)?.vertical ?? null
    if (vertical !== lastVertical) scope.postMessage({ type: 'lock', vertical })
    lastVertical = vertical
  }, 0)
}

scope.onmessage = (event) => {
  const message = event.data
  if (message.type === 'canvas') context = message.canvas.getContext('2d', { alpha: false })
  else if (message.type === 'channel') {
    message.port.onmessage = (portEvent: MessageEvent<RenderPortsMessage>) => {
      ports = portEvent.data.ports
      scheduleDraw()
    }
  } else if (message.type === 'source') pixels = new Uint8ClampedArray(message.pixels)
  else view = message
  scheduleDraw()
}
