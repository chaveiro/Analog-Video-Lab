import { useEffect, useRef, useState, type HTMLAttributes } from 'react'
import type { RenderMessage, RenderReply } from '../video-driver/renderWorker'
import type { VideoStandardDriver } from '../video-driver/videoDriver'
import { isImageUrl } from '../videoSource'

export type PanelView = { displayMode: 'raw' | 'tv'; colorMode: 'bw' | 'color' }

/** Gives the firmware worker the port it uses to push output timelines to a screen's render worker. */
export type ConnectRenderer = (screen: string, port: MessagePort) => void

/** A TV screen: the output of one firmware program (`id`) on screen `output` (tv1..tv5); `chain` = program ids from the source to it, ending with `id`. */
export type TvScreen = { id: string; chain: string[]; output: string }

function RasterCursor({ point, width, height }: { point: { x: number; y: number }; width: number; height: number }) {
  const x = point.x * width
  const y = point.y * height
  return <svg className="raster-cursor" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    <line x1={x} y1={0} x2={x} y2={height} />
    <line x1={0} y1={y} x2={width} y2={y} />
  </svg>
}

/**
 * Original-panel player. The app attaches the source to this element and samples its frames for the
 * firmware, so a link is downloaded and decoded once, by a player that is on the page.
 */
function SourceVideo({ onVideo, onSize }: { onVideo: (video: HTMLVideoElement | null) => void; onSize: (size: { width: number; height: number }) => void }) {
  return <video ref={onVideo} playsInline controls autoPlay loop onLoadedMetadata={(event) => onSize({ width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight })} />
}

/** A small TV set (antenna, screen): the toolbar buttons that show / hide the Source TV and the TV screens. */
export function TvIcon() {
  return <svg className="tv-icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M8 2.5l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    <rect x="2.5" y="6.5" width="19" height="13.5" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
    <rect x="5.5" y="9.5" width="13" height="7.5" rx="1" fill="currentColor" opacity="0.35" />
  </svg>
}

/** Compact per-panel view toggles: raw signal ↔ TV picture, B&W ↔ colour. Each button shows the current mode. */
function PanelViewToggles({ title, view, driver, onChange }: { title: string; view: PanelView; driver: VideoStandardDriver; onChange: (view: PanelView) => void }) {
  const raw = view.displayMode === 'raw'
  const color = view.colorMode === 'color'
  return <div className="panel-view" role="group" aria-label={`${title} view`}>
    <button title={raw ? `Raw ${driver.name} signal (all lines) — click for TV picture` : 'TV picture (visible lines) — click for raw signal'} onClick={() => onChange({ ...view, displayMode: raw ? 'tv' : 'raw' })}>{raw ? 'Raw' : 'TV'}</button>
    <button title={color ? 'Colour — click for black and white' : 'Black and white — click for colour'} onClick={() => onChange({ ...view, colorMode: color ? 'bw' : 'color' })}>{color ? 'Color' : 'B&W'}</button>
  </div>
}

/** A panel's sound: heard or muted (shown only when the firmware handles audio on this panel's path). */
export type PanelAudio = { on: boolean; onToggle: () => void }

function AudioToggle({ title, audio }: { title: string; audio: PanelAudio }) {
  return <div className="panel-view" role="group" aria-label={`${title} audio`}>
    <button className={audio.on ? undefined : 'muted'} aria-pressed={audio.on} title={audio.on ? `${title} audio on — click to mute` : `${title} audio muted — click to hear it`} onClick={audio.onToggle}>{audio.on ? 'Audio' : 'Muted'}</button>
  </div>
}

/** Without vertical lock, a TV shows NO SIGNAL after this long (a countdown runs until then). */
const NO_SIGNAL_DELAY_MS = 10000

/**
 * Firmware output (a TV screen), drawn by its own render worker on an OffscreenCanvas: the UI thread never
 * blocks on the per-pixel signal model, and the screens render in parallel. The output timelines go
 * from the firmware worker to the render worker over a MessageChannel, bypassing the UI thread.
 * In TV view the render worker reports the receiver's vertical lock: while it is lost the picture rolls
 * under a countdown, then NO SIGNAL covers it (the canvas keeps rendering, so a lock shows at once).
 */
function FirmwareOutputCanvas({ screen, title, driver, driverName, pixels, displayMode, colorMode, onConnect, onFps }: {
  screen: TvScreen
  title: string
  driver: VideoStandardDriver
  driverName: string
  pixels: Uint8ClampedArray | null
  displayMode: 'raw' | 'tv'
  colorMode: 'bw' | 'color'
  onConnect: ConnectRenderer
  /** Frames drawn per second, from the render worker (null: no canvas). */
  onFps: (fps: number | null) => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const workerRef = useRef<Worker | null>(null)
  const post = (message: RenderMessage, transfer: Transferable[] = []) => workerRef.current?.postMessage(message, transfer)
  /** When vertical lock was lost (performance.now), or null while locked / in raw view. */
  const [lostSince, setLostSince] = useState<number | null>(null)
  const [now, setNow] = useState(0)
  /** `lostSince` of the loss the user chose to ignore ("show anyway"); a new loss shows the overlay again. */
  const [ignoredLoss, setIgnoredLoss] = useState<number | null>(null)
  /** Where the signal departs from the standard's tolerances (TV view; empty: standard). */
  const [notes, setNotes] = useState<readonly string[]>([])

  // The canvas is created here, not in JSX: control of a canvas can be transferred only once.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const canvas = document.createElement('canvas')
    canvas.className = 'firmware-output'
    canvas.width = driver.rasterWidth
    canvas.height = driver.rasterHeight
    canvas.setAttribute('aria-label', `${title} ${driver.name} firmware output`)
    host.appendChild(canvas)
    const worker = new Worker(new URL('../video-driver/renderWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<RenderReply>) => {
      if (data.type === 'fps') {
        onFps(data.fps)
        return
      }
      const time = performance.now()
      setLostSince((since) => data.vertical === false ? since ?? time : null)
      setNow(time)
      setNotes(data.notes)
    }
    const offscreen = canvas.transferControlToOffscreen()
    worker.postMessage({ type: 'canvas', canvas: offscreen } satisfies RenderMessage, [offscreen])
    const channel = new MessageChannel()
    worker.postMessage({ type: 'channel', port: channel.port1 } satisfies RenderMessage, [channel.port1])
    onConnect(screen.id, channel.port2)
    workerRef.current = worker
    // Off screen (scrolled away, hidden) the render worker skips drawing: no CPU for a picture nobody sees.
    const observer = new IntersectionObserver(([entry]) => worker.postMessage({ type: 'visible', on: entry?.isIntersecting ?? true } satisfies RenderMessage))
    observer.observe(canvas)
    return () => {
      observer.disconnect()
      worker.terminate()
      canvas.remove()
      workerRef.current = null
      onFps(null)
    }
  }, [screen.id, title, driver, onConnect, onFps])

  useEffect(() => {
    // No source: the render worker drops its frame too (default grey picture, as when the page opens).
    if (!pixels) {
      post({ type: 'source', pixels: null })
      return
    }
    const copy = pixels.slice()
    post({ type: 'source', pixels: copy.buffer }, [copy.buffer])
  }, [pixels, screen.id])

  const chainKey = screen.chain.join(' ')
  useEffect(() => {
    post({ type: 'view', driver: driverName, screen: screen.id, chain: chainKey.split(' '), displayMode, colorMode })
  }, [driverName, screen.id, chainKey, displayMode, colorMode])

  // Countdown clock while the vertical lock is lost.
  useEffect(() => {
    if (lostSince === null) return
    const timer = setInterval(() => setNow(performance.now()), 250)
    return () => clearInterval(timer)
  }, [lostSince])

  const remaining = lostSince === null || lostSince === ignoredLoss ? null : Math.max(0, NO_SIGNAL_DELAY_MS - (now - lostSince))

  return <>
    <div ref={hostRef} className="firmware-output-host" />
    {notes.length > 0 && <div className="standard-chip" tabIndex={0} title={`Not standard ${driver.name} (the TV still shows what it can lock to):\n• ${notes.join('\n• ')}`}>
      Non-standard {driver.name}</div>}
    {remaining !== null && (remaining > 0
      ? <div className="vsync-countdown" role="status">Lost Sync {Math.ceil(remaining / 1000)} s</div>
      : <div className="no-signal screen-overlay"><b>NO SIGNAL</b><span>TV cannot lock to this signal</span>
        <button className="show-anyway" onClick={() => setIgnoredLoss(lostSince)} title="Show anyway until lock returns and is lost again">Ignore</button></div>)}
  </>
}

/** One video panel: the Source TV (the source picture), or a TV screen showing a firmware program's output. */
export function VideoPanel({
  title,
  driver,
  driverName,
  screen,
  firmware,
  valid = false,
  idleHint,
  sourceUrl,
  sourceLabel,
  pixels,
  view,
  onViewChange,
  audio,
  onClose,
  closeTitle,
  closed = false,
  rasterCursor = null,
  grip,
  headerProps,
  dropProps,
  dropSide = null,
  onConnectRenderer,
  onSourceVideo,
}: {
  title: string
  driver: VideoStandardDriver
  /** Video driver name for the render worker (board.json `videoDriver`). */
  driverName: string
  /** TV screens only; without it the panel is the Source TV. */
  screen?: TvScreen
  /** TV screens: the program's firmware and board, shown under the screen. */
  firmware?: string
  /** The program drives a valid mux output (TV screens). */
  valid?: boolean
  /** NO SIGNAL hint of a TV screen. */
  idleHint?: string
  sourceUrl: string
  sourceLabel: string
  /** Current source frame, input of the firmware output rendering. */
  pixels: Uint8ClampedArray | null
  /** TV screens only; the original panel shows the source as is. */
  view?: PanelView
  onViewChange?: (view: PanelView) => void
  /** Audio button, when the firmware handles audio on this panel's path. */
  audio?: PanelAudio
  /** × in the header: close the panel (the Source TV: reopened from its toolbar TV button; a TV screen: removed from
   *  the chain). */
  onClose?: () => void
  /** Tooltip of the × (default: close, reopen from the toolbar). */
  closeTitle?: string
  /** Closed but kept on the page, hidden (the Source TV: its player keeps feeding the firmware). */
  closed?: boolean
  rasterCursor?: { x: number; y: number } | null
  /** Grip at the start of the header: dragging it moves the whole video row up or down. */
  grip?: HTMLAttributes<HTMLElement>
  /** Header drag (TV screens): move this screen to another place in the chain. */
  headerProps?: HTMLAttributes<HTMLElement>
  /** Drop handlers for a dragged TV screen, and the side of this panel it would go to (a line is drawn there). */
  dropProps?: HTMLAttributes<HTMLElement>
  dropSide?: 'before' | 'after' | null
  /** Hands a render worker's channel port to the firmware worker (TV screens). */
  onConnectRenderer?: ConnectRenderer
  /** Original panel: receives its source `<video>` element (null when it is removed). */
  onSourceVideo?: (video: HTMLVideoElement | null) => void
}) {
  const [mediaSize, setMediaSize] = useState({ width: driver.rasterWidth, height: driver.rasterHeight })
  const isOriginal = !screen
  /** Still frame of the original panel: an image link (e.g. a test card). */
  const stillUrl = sourceUrl && isImageUrl(sourceUrl) ? sourceUrl : null
  const screenRef = useRef<HTMLDivElement>(null)
  const [fullscreen, setFullscreen] = useState(false)
  /** Frames the TV screen's render worker draws per second (null: not drawing). */
  const [screenFps, setScreenFps] = useState<number | null>(null)

  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement !== null && document.fullscreenElement === screenRef.current)
    document.addEventListener('fullscreenchange', update)
    return () => document.removeEventListener('fullscreenchange', update)
  }, [])

  const toggleFullscreen = () => {
    if (fullscreen) void document.exitFullscreen().catch(() => undefined)
    else void screenRef.current?.requestFullscreen().catch(() => undefined)
  }

  return <section className={`video-panel ${isOriginal ? 'original' : 'tv'}${closed ? ' closed' : ''}${dropSide ? ` tv-drop-${dropSide}` : ''}`} aria-hidden={closed || undefined} {...dropProps}>
    <header {...headerProps}><span>{grip && <span className="row-grip" aria-label="Move the video row" {...grip} title="Drag to move the video row up or down">⠿</span>}{title}</span><div className="panel-tools">{view && onViewChange && <PanelViewToggles title={title} view={view} driver={driver} onChange={onViewChange} />}{audio && <AudioToggle title={title} audio={audio} />}{document.fullscreenEnabled && <button className="panel-fullscreen" aria-label={`Show ${title} full screen`} title={`Show ${title} full screen (Esc to leave)`} onClick={toggleFullscreen}>⛶</button>}{onClose && <button className="panel-close" aria-label={`Close ${title}`} title={closeTitle ?? `Close ${title} (reopen it from its TV button on the toolbar)`} onClick={onClose}>×</button>}</div></header>
    <div className="screen" ref={screenRef} onDoubleClick={isOriginal ? undefined : toggleFullscreen}>
      {isOriginal && stillUrl
        ? <div className="bitmap-source"><img src={stillUrl} alt={sourceLabel} onLoad={(event) => setMediaSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} /></div>
        : isOriginal && sourceUrl && onSourceVideo
          ? <SourceVideo onVideo={onSourceVideo} onSize={setMediaSize} />
          : isOriginal
            ? <div className="no-signal"><b>NO SOURCE</b><span>Pick a preset, enter a link or load a video</span></div>
            : valid && screen && view && onConnectRenderer
            ? <FirmwareOutputCanvas screen={screen} title={title} driver={driver} driverName={driverName} pixels={pixels} displayMode={view.displayMode} colorMode={view.colorMode} onConnect={onConnectRenderer} onFps={setScreenFps} />
            : <div className="no-signal"><b>NO SIGNAL</b><span>{idleHint}</span></div>}

      {(isOriginal || valid) && rasterCursor && <RasterCursor point={rasterCursor} width={mediaSize.width} height={mediaSize.height} />}
    </div>

    <div className="format-overlay">
      {isOriginal
        ? (sourceUrl ? sourceLabel : `No source · ${driver.formatLabel}`)
        : [[`${screen?.output.toUpperCase() ?? ''} · ${driver.formatLabel}`, valid && screenFps !== null ? `${screenFps.toFixed(1)} fps` : null].filter(Boolean).join(' · '),
          firmware].filter(Boolean).join('\n')}
    </div>
  </section>
}
