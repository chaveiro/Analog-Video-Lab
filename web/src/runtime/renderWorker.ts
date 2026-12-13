import { EMPTY_TIMELINE, type OutputTimeline } from '../drivers/board/outputTimeline'
import type { EncodedFrame } from './encoderWorker'
import { compositeDriverFor, videoDriverFor } from '../drivers/video/videoDrivers'
import { encodedFrameFor, rasterFor } from '../drivers/video/foreignSource'
import type { ColorMode, DisplayMode, SourceInput, SourceSignal, TvDecoding } from '../drivers/video/videoDriver'

/**
 * Renders one TV screen (the output of one firmware program, or the Source TV) on an OffscreenCanvas, off the UI
 * thread. Inputs: view settings, the screen's signal path and source pixels from the UI; output timelines straight
 * from the firmware worker over a MessageChannel (they never pass through the UI thread); the encoded source from the
 * page's source encoder over another. The Source TV (an empty signal path) needs no timelines: it draws when its
 * source or view changes.
 */

type WorkerScope = {
  onmessage: ((event: MessageEvent<RenderMessage>) => void) | null
  postMessage: (message: RenderReply) => void
}

export type RenderView = {
  /** Video driver name (board.json `videoDriver`). */
  driver: string
  /** Screen key (the program id) and the program ids from the source to it. */
  screen: string
  chain: string[]
  displayMode: DisplayMode
  colorMode: ColorMode
  /** A chain whose signal a board generates: the digital model receiver or the standard's exact one. */
  decoding: TvDecoding
  /** How the source's composite is made (the Source TV decodes the standard encoder's). */
  signal: SourceSignal
}

/** UI → render worker. */
export type RenderMessage =
  | { type: 'canvas'; canvas: OffscreenCanvas }
  | { type: 'channel'; port: MessagePort }
  /** The port the page's source encoder sends its frames on (`EncodedFrame`). */
  | { type: 'encoder'; port: MessagePort }
  | { type: 'source'; pixels: ArrayBuffer | null }
  /** The screen's canvas is on screen; off screen (scrolled away, hidden) frames are not drawn. */
  | { type: 'visible'; on: boolean }
  | ({ type: 'view' } & RenderView)

/** Firmware worker → render worker (over the channel port): every board's timeline, by program id, on its own
 *  standard; with boards of several standards, `views` has each one's timelines on the others' time axes (by program
 *  id, then video driver name): a screen draws its chain on its own standard's. */
export type RenderTimelinesMessage = {
  type: 'timelines'
  timelines: Record<string, OutputTimeline>
  views?: Record<string, Record<string, OutputTimeline>>
}

/** Render worker → UI, when it changes: TV vertical lock (null in raw view, where no receiver is modelled) and where
 *  the signal departs from the standard's tolerances (TV view; empty: standard). */
export type RenderLockMessage = { type: 'lock'; vertical: boolean | null; notes: readonly string[]; format?: string; compositeView?: boolean }
/** Render worker → UI, every second: frames drawn per second (0 while nothing new arrives or off screen). */
export type RenderFpsMessage = { type: 'fps'; fps: number }
export type RenderReply = RenderLockMessage | RenderFpsMessage

/** Frame rate report interval (ms). */
const FPS_INTERVAL_MS = 1000
/** Changed notes reach the UI at most this often (a change of vertical lock at once): a signal whose measured
 *  departures differ frame by frame would otherwise re-render its panel on every frame. */
const NOTES_INTERVAL_MS = 1000
/** A screen without vertical hold rolls on in time: drawn again after this long when nothing new arrived (every board
 *  paused on a still source sends no new data, and the picture would stop mid-roll). */
const ROLL_REDRAW_MS = 40

const scope = globalThis as unknown as WorkerScope
let context: OffscreenCanvasRenderingContext2D | null = null
let pixels: Uint8ClampedArray | null = null
/** `pixels` on the screen's raster (the same array when it already is). */
let scaled: { of: Uint8ClampedArray; driver: string; pixels: Uint8ClampedArray } | null = null
/** A frame of the page's source encoder. */
type Encoded = { driver: string; colorMode: ColorMode; frame: Float32Array }
/** The source encoder's last frame. */
let encoded: Encoded | null = null
/** `encoded` of another standard, resampled for the screen's (`sourceOf`). */
let converted: { of: Encoded; driver: string; frame: Float32Array | null } | null = null
let view: RenderView | null = null
let timelines: Record<string, OutputTimeline> | null = null
let views: Record<string, Record<string, OutputTimeline>> | undefined
let scheduled = false
/** The next draw of a rolling picture when nothing new arrives. */
let rollTimer: ReturnType<typeof setTimeout> | undefined
let visible = true
/** The lock last sent to the UI (its notes joined), when, and a later one waiting for `NOTES_INTERVAL_MS`. */
let sentVertical: boolean | null | undefined
let sentNotes = ''
let sentAt = -Infinity
let waitingLock: RenderLockMessage | null = null
let lockTimer: ReturnType<typeof setTimeout> | undefined
let frames = 0
let framesSince = performance.now()
setInterval(() => {
  const now = performance.now()
  scope.postMessage({ type: 'fps', fps: (frames * 1000) / (now - framesSince) })
  frames = 0
  framesSince = now
}, FPS_INTERVAL_MS)

/** The screen's source: the raster for the signal model, else the encoder's frame of the view's signal (null until it
 *  comes), another standard's resampled onto the screen's (kept for the next draws of the same frame). */
const sourceOf = ({ signal, driver }: RenderView): SourceInput | null => {
  // The raster on the screen's standard (the source's is the lab's; the composite standards' rasters share their 720
  // pixels a line).
  if (signal === 'model') {
    if (!pixels) return { pixels: null, encoded: null }
    if (scaled?.of !== pixels || scaled.driver !== driver) {
      const target = videoDriverFor(driver)
      scaled = { of: pixels, driver, pixels: rasterFor(pixels, target.rasterWidth, pixels.length / 4 / target.rasterWidth, target) }
    }
    return { pixels: scaled.pixels, encoded: null }
  }
  if (encoded?.colorMode !== signal) return null
  if (encoded.driver === driver) return { pixels: null, encoded: encoded.frame }
  if (converted?.of !== encoded || converted.driver !== driver) {
    converted = { of: encoded, driver, frame: encodedFrameFor(encoded.frame, compositeDriverFor(encoded.driver), compositeDriverFor(driver)) }
  }
  return { pixels: null, encoded: converted.frame }
}

const lockKey = (message: RenderLockMessage) => `${message.format ?? ''}\n${message.compositeView ? 1 : 0}\n${message.notes.join('\n')}`
const sendLock = (message: RenderLockMessage) => {
  clearTimeout(lockTimer)
  lockTimer = undefined
  waitingLock = null
  sentVertical = message.vertical
  sentNotes = lockKey(message)
  sentAt = performance.now()
  scope.postMessage(message)
}
/** The lock of the frame drawn: sent when it changes (notes at most every `NOTES_INTERVAL_MS`, the latest). */
const reportLock = (message: RenderLockMessage) => {
  if (message.vertical !== sentVertical) return sendLock(message)
  if (lockKey(message) === sentNotes) {
    waitingLock = null
    return
  }
  const wait = sentAt + NOTES_INTERVAL_MS - performance.now()
  if (wait <= 0) return sendLock(message)
  waitingLock = message
  lockTimer ??= setTimeout(() => {
    lockTimer = undefined
    if (waitingLock) sendLock(waitingLock)
  }, wait)
}

// Messages only store the latest state; a draw that runs late renders the newest frame, never a backlog.
// Off screen nothing is drawn; coming back on screen draws the latest frame at once.
const scheduleDraw = () => {
  if (scheduled || !visible) return
  scheduled = true
  setTimeout(() => {
    scheduled = false
    if (!context || !view || (!timelines && view.chain.length > 0)) return
    const source = sourceOf(view)
    if (!source) return
    const standard = view.driver
    const chain = view.chain.map((id) => views?.[id]?.[standard] ?? timelines?.[id] ?? EMPTY_TIMELINE)
    const lock = videoDriverFor(view.driver).drawFrame(context, chain, source, view.displayMode, view.colorMode, view.screen, view.decoding)
    frames++
    reportLock({ type: 'lock', vertical: lock?.vertical ?? null, notes: lock?.notes ?? [], format: lock?.format, compositeView: lock?.compositeView })
    clearTimeout(rollTimer)
    rollTimer = lock?.vertical === false ? setTimeout(scheduleDraw, ROLL_REDRAW_MS) : undefined
  }, 0)
}

scope.onmessage = (event) => {
  const message = event.data
  if (message.type === 'canvas') context = message.canvas.getContext('2d', { alpha: false })
  else if (message.type === 'channel') {
    message.port.onmessage = (portEvent: MessageEvent<RenderTimelinesMessage>) => {
      timelines = portEvent.data.timelines
      views = portEvent.data.views
      scheduleDraw()
    }
  } else if (message.type === 'encoder') {
    message.port.onmessage = ({ data }: MessageEvent<EncodedFrame>) => {
      encoded = { driver: data.driver, colorMode: data.colorMode, frame: new Float32Array(data.frame) }
      scheduleDraw()
    }
  } else if (message.type === 'source') {
    pixels = message.pixels ? new Uint8ClampedArray(message.pixels) : null
    // Only the signal model draws the raster (an encoder signal draws the encoder's frames).
    if (view?.signal !== 'model') return
  } else if (message.type === 'visible') visible = message.on
  else view = message
  scheduleDraw()
}
