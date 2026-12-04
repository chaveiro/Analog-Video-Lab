import { EMPTY_TIMELINE, type OutputTimeline } from '../board-driver/outputTimeline'
import { videoDriverFor } from './videoDrivers'
import type { ColorMode, DisplayMode } from './videoDriver'

/**
 * Renders one TV screen (the output of one firmware program) on an OffscreenCanvas, off the UI thread.
 * Inputs: view settings, the screen's signal path and source pixels from the UI; output timelines straight from
 * the firmware worker over a MessageChannel (they never pass through the UI thread).
 */

type WorkerScope = {
  onmessage: ((event: MessageEvent<RenderMessage>) => void) | null
  postMessage: (message: RenderLockMessage) => void
}

export type RenderView = {
  /** Video driver name (board.json `videoDriver`). */
  driver: string
  /** Screen key (the program id) and the program ids from the source to it. */
  screen: string
  chain: string[]
  displayMode: DisplayMode
  colorMode: ColorMode
}

/** UI → render worker. */
export type RenderMessage =
  | { type: 'canvas'; canvas: OffscreenCanvas }
  | { type: 'channel'; port: MessagePort }
  | { type: 'source'; pixels: ArrayBuffer | null }
  /** The screen's canvas is on screen; off screen (scrolled away, hidden) frames are not drawn. */
  | { type: 'visible'; on: boolean }
  | ({ type: 'view' } & RenderView)

/** Firmware worker → render worker (over the channel port): every board's timeline, by program id. */
export type RenderTimelinesMessage = { type: 'timelines'; timelines: Record<string, OutputTimeline> }

/** Render worker → UI, when it changes: TV vertical lock (null in raw view, where no receiver is modelled) and where
 *  the signal departs from the standard's norm (TV view; empty: standard). */
export type RenderLockMessage = { type: 'lock'; vertical: boolean | null; notes: readonly string[] }

const scope = globalThis as unknown as WorkerScope
let context: OffscreenCanvasRenderingContext2D | null = null
let pixels: Uint8ClampedArray | null = null
let view: RenderView | null = null
let timelines: Record<string, OutputTimeline> | null = null
let scheduled = false
let visible = true
let lastLock: string | undefined

// Messages only store the latest state; a draw that runs late renders the newest frame, never a backlog.
// Off screen nothing is drawn; coming back on screen draws the latest frame at once.
const scheduleDraw = () => {
  if (scheduled || !visible) return
  scheduled = true
  setTimeout(() => {
    scheduled = false
    if (!context || !view || !timelines) return
    const chain = view.chain.map((id) => timelines?.[id] ?? EMPTY_TIMELINE)
    const lock = videoDriverFor(view.driver).drawFrame(context, chain, pixels, view.displayMode, view.colorMode, view.screen)
    const message: RenderLockMessage = { type: 'lock', vertical: lock?.vertical ?? null, notes: lock?.notes ?? [] }
    const key = `${message.vertical}|${message.notes.join('|')}`
    if (key !== lastLock) scope.postMessage(message)
    lastLock = key
  }, 0)
}

scope.onmessage = (event) => {
  const message = event.data
  if (message.type === 'canvas') context = message.canvas.getContext('2d', { alpha: false })
  else if (message.type === 'channel') {
    message.port.onmessage = (portEvent: MessageEvent<RenderTimelinesMessage>) => {
      timelines = portEvent.data.timelines
      scheduleDraw()
    }
  } else if (message.type === 'source') pixels = message.pixels ? new Uint8ClampedArray(message.pixels) : null
  else if (message.type === 'visible') visible = message.on
  else view = message
  scheduleDraw()
}
