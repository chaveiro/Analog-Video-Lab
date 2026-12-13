import { useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'
import type { ConnectEncoder } from '../lab/useSourceEncoder'
import type { RenderMessage, RenderReply } from '../runtime/renderWorker'
import type { SourceSignal, TvDecoding, VideoStandardDriver } from '../drivers/video/videoDriver'
import { COMPOSITE_STANDARDS, videoDriverFor } from '../drivers/video/videoDrivers'
import { isImageUrl } from '../source/videoSource'
import { PlayPauseIcon, SourceIcon, TvIcon, WarningIcon } from './icons'
import { PanelBar } from './PanelHeading'
import { sourceSignalOf, type SourceView } from './sourceView'

/** A TV screen's view: raw signal or TV picture, colour or black and white, and how a signal a board generates is
 *  decoded (the digital model receiver or the standard's exact, sampled one). */
export type PanelView = { displayMode: 'raw' | 'tv'; colorMode: 'bw' | 'color'; decoding: TvDecoding }

/** Gives the firmware worker the port it uses to push output timelines to a screen's render worker. */
export type ConnectRenderer = (screen: string, port: MessagePort) => void

/** A TV screen: the output of one firmware program (`id`) on screen `output` (tv1..tv5); `chain` = program ids from the source to it, ending with `id`. */
export type TvScreen = { id: string; chain: string[]; output: string }

/** The Source TV as a screen of the render worker: the source alone (no program on its path). */
const SOURCE_SCREEN: TvScreen = { id: 'source', chain: [], output: 'source' }
/** The Source TV fed by the standard's encoder: its TV picture, in colour (a black and white signal shows as such). */
const SOURCE_TV_VIEW: PanelView = { displayMode: 'tv', colorMode: 'color', decoding: 'exact' }

/** Display shape of a screen, as a widescreen TV switches it: the raster (PAL 720×576, NTSC 720×480) is shown stretched
 *  to it (4:3, or 16:9 for an anamorphic picture). */
export type ScreenAspect = '4:3' | '16:9'
/** The shape of the source media, one object per media loaded (each load sets every screen's shape, even the same). */
export type MediaShape = { readonly aspect: ScreenAspect }
/** The Source TV's Select source menu: open or not, its toggle, what it holds (the app's source controls), whether
 *  its button asks for attention (no source playing), and whether the current source failed to load. */
export type SourceMenu = { open: boolean; onToggle: () => void; content: ReactNode; attention: boolean; failed: boolean }
const ASPECT_RATIO: Record<ScreenAspect, number> = { '4:3': 4 / 3, '16:9': 16 / 9 }
/** The shape nearest to a picture's (the geometric mean of 4:3 and 16:9 between them). */
const nearestAspect = ({ width, height }: { width: number; height: number }): ScreenAspect =>
  width / height >= Math.sqrt(ASPECT_RATIO['4:3'] * ASPECT_RATIO['16:9']) ? '16:9' : '4:3'

/** 4:3 ↔ 16:9 button (shows the current shape). */
function AspectButton({ aspect, onChange }: { aspect: ScreenAspect; onChange: (aspect: ScreenAspect) => void }) {
  const wide = aspect === '16:9'
  return <button title={wide ? '16:9 screen (anamorphic picture) — click for 4:3' : '4:3 screen — click for 16:9 (anamorphic picture)'}
    onClick={() => onChange(wide ? '4:3' : '16:9')}>{aspect}</button>
}

/** Scope cursor cross over the picture (normalized point), on the screen's shape. */
function RasterCursor({ point, ratio }: { point: { x: number; y: number }; ratio: number }) {
  const width = 1000 * ratio
  const height = 1000
  const x = point.x * width
  const y = point.y * height
  return <svg className="raster-cursor" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    <line x1={x} y1={0} x2={x} y2={height} />
    <line x1={0} y1={y} x2={width} y2={y} />
  </svg>
}

/**
 * Original-panel player. The app attaches the source to this element and samples its frames for the
 * firmware, so a link is downloaded and decoded once, by a player that is on the page (hidden while the Source TV
 * shows the encoder's signal: it plays on).
 */
function SourceVideo({ onVideo, onSize, hidden }: { onVideo: (video: HTMLVideoElement | null) => void; onSize: (size: { width: number; height: number }) => void; hidden: boolean }) {
  return <video ref={onVideo} hidden={hidden} playsInline controls autoPlay loop onLoadedMetadata={(event) => onSize({ width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight })} />
}

/** Compact per-panel view toggles: raw signal ↔ TV picture, the screen shape, B&W ↔ colour and, on a screen whose
 *  signal a board generates, Model ↔ the standard's receiver. Each button shows the current mode. */
function PanelViewToggles({ title, view, driver, generated, compositeView, onChange, aspect, onAspect }: {
  title: string
  view: PanelView
  driver: VideoStandardDriver
  generated: boolean
  /** The signal of a monitor driver is also usable as composite (its Raw view). */
  compositeView: boolean
  onChange: (view: PanelView) => void
  aspect: ScreenAspect
  onAspect: (aspect: ScreenAspect) => void
}) {
  const raw = view.displayMode === 'raw'
  const color = view.colorMode === 'color'
  const model = view.decoding === 'model'
  return <div className="panel-view" role="group" aria-label={`${title} view`}>
    {(driver.composite || (driver.compositeView && compositeView)) && <button title={raw ? `Raw ${driver.name} signal (all lines) — click for TV picture` : 'TV picture (visible lines) — click for raw signal'} onClick={() => onChange({ ...view, displayMode: raw ? 'tv' : 'raw' })}>{raw ? 'Raw' : 'TV'}</button>}
    <AspectButton aspect={aspect} onChange={onAspect} />
    {driver.composite && <button title={color ? 'Colour — click for black and white' : 'Black and white — click for colour'} onClick={() => onChange({ ...view, colorMode: color ? 'bw' : 'color' })}>{color ? 'Color' : 'B&W'}</button>}
    {generated && driver.composite && <button aria-pressed={!model} title={model
      ? `Model receiver: the picture worked out from the boards' outputs (an ideal digital decoder: no cross-colour, no filter ringing; fast) — click for the exact ${driver.name} receiver`
      : `Exact ${driver.name} receiver: the composite sampled and decoded as a TV does (filters, cross-colour; slower) — click for the model receiver`}
      onClick={() => onChange({ ...view, decoding: model ? 'exact' : 'model' })}>{model ? 'Model' : driver.name}</button>}
  </div>
}

/** A panel's sound: heard or muted (shown only when the firmware handles audio on this panel's path). Clicking the
 *  screen of a muted panel unmutes it (the others mute); the button mutes. */
export type PanelAudio = { on: boolean; onToggle: () => void }

/** Source TV toggles: the screen shape, then the source standard button (cycles the signal model of the boards'
 *  standard, then each composite standard's encoder) and, while an encoder makes it, colour ↔ black and white on its
 *  left. `driver`: the Source TV's (the encoder's standard, else the boards'). */
function SourceViewToggles({ view, driver, onChange, aspect, onAspect }: {
  view: SourceView
  driver: VideoStandardDriver
  onChange: (view: SourceView) => void
  aspect: ScreenAspect
  onAspect: (aspect: ScreenAspect) => void
}) {
  const color = view.colorMode === 'color'
  const choices = [null, ...COMPOSITE_STANDARDS]
  const next = choices[(choices.indexOf(view.encoder) + 1) % choices.length]
  const nextLabel = next ? `the ${videoDriverFor(next).name} encoder` : 'the signal model'
  return <div className="panel-view" role="group" aria-label="Source signal">
    <AspectButton aspect={aspect} onChange={onAspect} />
    {view.encoder && <button title={color ? 'Colour signal — click for a black and white signal (no chroma, no burst)' : 'Black and white signal (no chroma, no burst) — click for colour'}
      onClick={() => onChange({ ...view, colorMode: color ? 'bw' : 'color' })}>{color ? 'Color' : 'B&W'}</button>}
    <button aria-pressed={view.encoder !== null} title={view.encoder
      ? `${driver.name} encoder: the source as a studio encoder makes it (Y and C, the real subcarrier), as a TV decodes it; the boards get this signal whatever their standard — click for ${nextLabel}`
      : `Signal model of the boards' standard (${driver.name}): picture luminance and the standard's burst, no encoder — click for ${nextLabel}`}
      onClick={() => onChange({ ...view, encoder: next })}>{view.encoder ? driver.name : 'Model'}</button>
  </div>
}

function AudioToggle({ title, audio }: { title: string; audio: PanelAudio }) {
  return <div className="panel-view" role="group" aria-label={`${title} audio`}>
    <button className={`panel-audio${audio.on ? '' : ' muted'}`} aria-pressed={audio.on} aria-label={audio.on ? `Mute ${title}` : `Hear ${title}`}
      title={audio.on ? `${title} audio on — click to mute` : `${title} audio muted — click to hear it`} onClick={audio.onToggle}>
      <span aria-hidden="true">{audio.on ? '🔊' : '🔇'}</span>
    </button>
  </div>
}

/** A TV screen's MCU core: running or paused, and the action that switches it. */
export type PanelRun = { running: boolean; onToggle: () => void }

/** Run / pause button of a TV screen's MCU core: shows the action (play while paused, pause while running); paused,
 *  it glows to ask for a click. */
function RunButton({ title, run }: { title: string; run: PanelRun }) {
  return <div className="panel-view" role="group" aria-label={`${title} MCU`}>
    <button className={`panel-run${run.running ? '' : ' attention'}`} aria-pressed={run.running}
      aria-label={run.running ? `Pause ${title}'s MCU` : `Run ${title}'s MCU`}
      title={run.running ? `${title}'s MCU is running — click to pause it` : `${title}'s MCU is paused — click to run it`} onClick={run.onToggle}>
      <PlayPauseIcon running={run.running} />
    </button>
  </div>
}

/** A TV's vertical hold: locked (or raw view), lost with the countdown running (the picture rolls), or lost for longer
 *  than a TV waits (`NO_SIGNAL_DELAY_MS`). */
type SyncState = 'locked' | 'rolling' | 'lost'

/** The warning sign's state: hidden (all fine), white (timing outside the standard, locked), orange (no vertical
 *  sync, countdown running), red, flashing (countdown over). */
const warningLevel = (sync: SyncState, notes: readonly string[]) =>
  sync === 'lost' ? 'lost' : sync === 'rolling' ? 'rolling' : notes.length > 0 ? 'timing' : null

/** One-line description of the warning (the sign's tooltip). */
function warningSummary(sync: SyncState, notes: readonly string[], driver: VideoStandardDriver): string {
  if (sync === 'lost') return `No Signal, TV cannot lock onto vertical sync.`
  if (sync === 'rolling') return 'No vertical sync, picture rolls.'
  return `TV Locked, but signal outside the ${driver.name} standard (${notes.length} issue${notes.length > 1 ? 's' : ''}).`
}

/** Window describing the TV's signal problem: the vertical hold and where the signal departs from the standard's
 *  tolerances (kept up to date while open). */
function StandardNotesDialog({ title, driver, sync, notes, onClose }: { title: string; driver: VideoStandardDriver; sync: SyncState; notes: readonly string[]; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  useEffect(() => dialogRef.current?.showModal(), [])
  return <dialog ref={dialogRef} className={`standard-dialog ${warningLevel(sync, notes) ?? 'fine'}`} aria-labelledby="standard-dialog-title" onClose={onClose}>
    <h3 id="standard-dialog-title">{title}: {warningLevel(sync, notes) ? warningSummary(sync, notes, driver) : `standard ${driver.name} signal`}</h3>
    {sync === 'rolling' && <p>No Signal: no vertical sync field. The picture rolls. After {NO_SIGNAL_DELAY_MS / 1000}s.</p>}
    {sync === 'lost' && <p>No Signal: picture is still drawn, rolling.</p>}
    {notes.length > 0
      ? <>
        <p>{driver.name} standard's tolerances not met{sync === 'locked' ? ', the TV still locks to it' : ''}:</p>
        <ul>{notes.map((note) => <li key={note}>{note}</li>)}</ul>
      </>
      : <p>The signal's timing is within the {driver.name} standard's tolerances.</p>}
    <button onClick={() => dialogRef.current?.close()}>Close</button>
  </dialog>
}

/** Without vertical lock, a TV shows NO SIGNAL after this long: a countdown runs until then, then the warning sign
 *  turns red. */
const NO_SIGNAL_DELAY_MS = 10000

/**
 * A TV screen (a firmware output, or the Source TV fed by the standard's encoder), drawn by its own render worker on
 * an OffscreenCanvas: the UI thread never blocks on the per-pixel signal model, and the screens render in parallel.
 * The output timelines go from the firmware worker to the render worker over a MessageChannel (`onConnect`),
 * bypassing the UI thread. In TV view the render worker reports the receiver's vertical lock: while it is lost the
 * picture rolls under a countdown (`onSync`: the panel's warning sign turns orange, then red when it runs out; the
 * picture keeps rendering, so a lock shows at once).
 */
function ScreenCanvas({ screen, title, driver, driverName, pixels, displayMode, colorMode, decoding, signal, onConnect, onEncoder, onFps, onNotes, onFormat, onCompositeView, onSync }: {
  screen: TvScreen
  title: string
  driver: VideoStandardDriver
  driverName: string
  pixels: Uint8ClampedArray | null
  displayMode: 'raw' | 'tv'
  colorMode: 'bw' | 'color'
  decoding: TvDecoding
  /** How the source's composite is made. */
  signal: SourceSignal
  /** Firmware outputs: hands the firmware worker the port for this screen's timelines. */
  onConnect?: ConnectRenderer
  /** Subscribes the render worker to the page's source encoder (the encoded source, made once for every screen). */
  onEncoder: ConnectEncoder
  /** Frames drawn per second, from the render worker (null: no canvas). */
  onFps: (fps: number | null) => void
  /** Where the signal departs from the standard's tolerances (empty: standard), on each change. */
  onNotes: (notes: readonly string[]) => void
  /** The mode a monitor detected (undefined: the driver's label). */
  onFormat: (format: string | undefined) => void
  /** Whether a monitor's signal is also usable as composite (its Raw view), on each change. */
  onCompositeView: (usable: boolean) => void
  /** The vertical hold, on each change. */
  onSync: (sync: SyncState) => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const workerRef = useRef<Worker | null>(null)
  const post = (message: RenderMessage, transfer: Transferable[] = []) => workerRef.current?.postMessage(message, transfer)
  /** When vertical lock was lost (performance.now), or null while locked / in raw view. */
  const [lostSince, setLostSince] = useState<number | null>(null)
  const [now, setNow] = useState(0)

  // The canvas is created here, not in JSX: control of a canvas can be transferred only once.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const canvas = document.createElement('canvas')
    canvas.className = 'firmware-output'
    canvas.width = driver.rasterWidth
    canvas.height = driver.rasterHeight
    canvas.setAttribute('aria-label', `${title} ${driver.name} picture`)
    host.appendChild(canvas)
    const worker = new Worker(new URL('../runtime/renderWorker.ts', import.meta.url), { type: 'module' })
    /** The notes last reported, joined: the panel re-renders only when they change, not on every frame. */
    let notesKey = ''
    let formatSeen: string | undefined
    let compositeSeen = false
    /** Vertical lock lost (the panel re-renders only when that changes; the countdown has its own clock). */
    let lost = false
    worker.onmessage = ({ data }: MessageEvent<RenderReply>) => {
      if (data.type === 'fps') {
        onFps(data.fps)
        return
      }
      if ((data.vertical === false) !== lost) {
        lost = !lost
        const time = performance.now()
        setNow(time)
        setLostSince(lost ? time : null)
      }
      if (data.format !== formatSeen) {
        formatSeen = data.format
        onFormat(data.format)
      }
      if (Boolean(data.compositeView) !== compositeSeen) {
        compositeSeen = !compositeSeen
        onCompositeView(compositeSeen)
      }
      const key = data.notes.join('\n')
      if (key !== notesKey) {
        notesKey = key
        onNotes(data.notes)
      }
    }
    const offscreen = canvas.transferControlToOffscreen()
    worker.postMessage({ type: 'canvas', canvas: offscreen } satisfies RenderMessage, [offscreen])
    if (onConnect) {
      const channel = new MessageChannel()
      worker.postMessage({ type: 'channel', port: channel.port1 } satisfies RenderMessage, [channel.port1])
      onConnect(screen.id, channel.port2)
    }
    const encoderSubscriber = `screen:${screen.id}`
    const encoderChannel = new MessageChannel()
    worker.postMessage({ type: 'encoder', port: encoderChannel.port1 } satisfies RenderMessage, [encoderChannel.port1])
    onEncoder(encoderSubscriber, encoderChannel.port2)
    workerRef.current = worker
    // Off screen (scrolled away, hidden) the render worker skips drawing: no CPU for a picture nobody sees.
    const observer = new IntersectionObserver(([entry]) => worker.postMessage({ type: 'visible', on: entry?.isIntersecting ?? true } satisfies RenderMessage))
    observer.observe(canvas)
    return () => {
      observer.disconnect()
      onEncoder(encoderSubscriber, null)
      worker.terminate()
      canvas.remove()
      workerRef.current = null
      onFps(null)
      onNotes([])
      onFormat(undefined)
      onCompositeView(false)
    }
  }, [screen.id, title, driver, onConnect, onEncoder, onFps, onNotes, onFormat, onCompositeView])

  useEffect(() => {
    // An encoder signal: the render worker draws the encoder's frames, not the raster (no copy for it).
    if (signal !== 'model') return
    // No source: the render worker drops its frame too (default grey picture, as when the page opens).
    if (!pixels) {
      post({ type: 'source', pixels: null })
      return
    }
    const copy = pixels.slice()
    post({ type: 'source', pixels: copy.buffer }, [copy.buffer])
  }, [pixels, signal, screen.id])

  const chainKey = screen.chain.join(' ')
  useEffect(() => {
    post({ type: 'view', driver: driverName, screen: screen.id, chain: chainKey ? chainKey.split(' ') : [], displayMode, colorMode, decoding, signal })
  }, [driverName, screen.id, chainKey, displayMode, colorMode, decoding, signal])

  // Countdown clock while the vertical lock is lost (until it runs out).
  const remaining = lostSince === null ? null : Math.max(0, NO_SIGNAL_DELAY_MS - (now - lostSince))
  const counting = remaining !== null && remaining > 0
  useEffect(() => {
    if (!counting) return
    const timer = setInterval(() => setNow(performance.now()), 250)
    return () => clearInterval(timer)
  }, [counting])

  const sync: SyncState = remaining === null ? 'locked' : remaining > 0 ? 'rolling' : 'lost'
  useEffect(() => onSync(sync), [sync, onSync])
  useEffect(() => () => onSync('locked'), [onSync])

  return <>
    <div ref={hostRef} className="firmware-output-host" />
    {counting && <div className="vsync-countdown" role="status">Lost Sync {Math.ceil(remaining / 1000)} s</div>}
  </>
}

/** One video panel: the Source TV (the source picture), or a TV screen showing a firmware program's output. */
export function VideoPanel({
  title,
  driver,
  driverName,
  screen,
  generated = false,
  firmware,
  valid = false,
  idleHint,
  sourceUrl,
  sourceLabel,
  pixels,
  sourceView,
  onSourceViewChange,
  view,
  onViewChange,
  audio,
  run,
  onClose,
  closeTitle,
  closed = false,
  rasterCursor = null,
  grip,
  headerProps,
  dropProps,
  dropSide = null,
  onConnectRenderer,
  onConnectEncoder,
  onSourceVideo,
  mediaShape,
  onMediaShape,
  sourceMenu,
}: {
  title: string
  driver: VideoStandardDriver
  /** Video driver name for the render worker (board.json `videoDriver`). */
  driverName: string
  /** TV screens only; without it the panel is the Source TV. */
  screen?: TvScreen
  /** TV screens: a board on the screen's path generates its whole signal (the screen has a Model / exact receiver
   *  button). */
  generated?: boolean
  /** TV screens: the program's firmware and board, shown under the screen. */
  firmware?: string
  /** The program drives a valid mux output (TV screens). */
  valid?: boolean
  /** STANDBY hint of a TV screen (its program drives no video yet). */
  idleHint?: string
  sourceUrl: string
  sourceLabel: string
  /** Current source frame, input of the firmware output rendering. */
  pixels: Uint8ClampedArray | null
  /** How the source's composite is made; the Source TV changes it (its signal toggles). */
  sourceView: SourceView
  onSourceViewChange?: (view: SourceView) => void
  /** TV screens only; the original panel shows the source as is. */
  view?: PanelView
  onViewChange?: (view: PanelView) => void
  /** Audio button, when the firmware handles audio on this panel's path. */
  audio?: PanelAudio
  /** TV screens: run / pause button of the program's MCU core. */
  run?: PanelRun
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
  /** Subscribes a screen's render worker to the page's source encoder. */
  onConnectEncoder: ConnectEncoder
  /** Original panel: receives its source `<video>` element (null when it is removed). */
  onSourceVideo?: (video: HTMLVideoElement | null) => void
  /** The source media's shape: every screen takes it when a media is loaded (its button changes it after). */
  mediaShape: MediaShape
  /** Original panel: the shape of each media it loads (the nearest to its size). */
  onMediaShape?: (shape: MediaShape) => void
  /** Original panel: the Select source menu (presets, link, file), opened over the picture by its header button. */
  sourceMenu?: SourceMenu
}) {
  /** Screen shape: the source media's on each load (4:3 until one says otherwise); the button changes it. */
  const [aspect, setAspect] = useState<ScreenAspect>(mediaShape.aspect)
  const [followedShape, setFollowedShape] = useState(mediaShape)
  if (mediaShape !== followedShape) {
    setFollowedShape(mediaShape)
    setAspect(mediaShape.aspect)
  }
  const onMediaSize = (size: { width: number; height: number }) => onMediaShape?.({ aspect: nearestAspect(size) })
  const isOriginal = !screen
  /** Still frame of the original panel: an image link (e.g. a test card). */
  const stillUrl = sourceUrl && isImageUrl(sourceUrl) ? sourceUrl : null
  const screenRef = useRef<HTMLDivElement>(null)
  const [fullscreen, setFullscreen] = useState(false)
  /** Frames the TV screen's render worker draws per second (null: not drawing). */
  const [screenFps, setScreenFps] = useState<number | null>(null)
  /** Where the TV screen's signal departs from the standard's tolerances (empty: standard), and its window. */
  const [notes, setNotes] = useState<readonly string[]>([])
  const [detectedFormat, setDetectedFormat] = useState<string | undefined>()
  const [compositeOk, setCompositeOk] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)
  /** The TV's vertical hold (`locked` while not drawing), and the warning sign it gives with the notes. */
  const [sync, setSync] = useState<SyncState>('locked')
  const level = warningLevel(sync, notes)
  const signal = sourceSignalOf(sourceView)
  /** The Source TV shows the standard encoder's signal as a TV decodes it (its player plays on, hidden). */
  const encodedSource = isOriginal && sourceView.encoder !== null && sourceUrl !== ''

  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement !== null && document.fullscreenElement === screenRef.current)
    document.addEventListener('fullscreenchange', update)
    return () => document.removeEventListener('fullscreenchange', update)
  }, [])

  const toggleFullscreen = () => {
    if (fullscreen) void document.exitFullscreen().catch(() => undefined)
    else void screenRef.current?.requestFullscreen().catch(() => undefined)
  }

  /** The Select source menu is open: the header keeps only its button, full screen and close. */
  const selecting = sourceMenu?.open ?? false

  return <section className={`video-panel ${isOriginal ? 'original' : 'tv'}${closed ? ' closed' : ''}${dropSide ? ` tv-drop-${dropSide}` : ''}`} aria-hidden={closed || undefined}
    style={{ '--screen-ratio': ASPECT_RATIO[aspect] } as CSSProperties} {...dropProps}>
    <header {...headerProps}><PanelBar corner={<>
      {sourceMenu && <button className={`panel-source${sourceMenu.attention ? ' attention' : ''}${sourceMenu.failed ? ' failed' : ''}`} aria-pressed={selecting} aria-label="Select source"
        title={selecting ? 'Close the source selection' : `Select source: a preset, a link or a local file${sourceMenu.failed ? ' (the source failed to load)' : sourceMenu.attention ? ' (nothing playing)' : ''}`} onClick={sourceMenu.onToggle}><SourceIcon /></button>}
      {document.fullscreenEnabled && <button className="panel-fullscreen" aria-label={`Show ${title} full screen`} title={`Show ${title} full screen (Esc to leave)`} onClick={toggleFullscreen}>⛶</button>}
      {onClose && <button className="panel-close" aria-label={`Close ${title}`} title={closeTitle ?? `Close ${title} (reopen it from its TV button on the toolbar)`} onClick={onClose}>×</button>}
    </>} tools={<>
      {!selecting && <>
        {level && <button className={`panel-warning ${level}`} aria-label={`${title}: ${warningSummary(sync, notes, driver)}`} title={`${warningSummary(sync, notes, driver)} — click for details`} onClick={() => setNotesOpen(true)}><WarningIcon /></button>}
        {view && onViewChange && <PanelViewToggles title={title} view={view} driver={driver} generated={generated} compositeView={compositeOk} onChange={onViewChange} aspect={aspect} onAspect={setAspect} />}
        {onSourceViewChange && <SourceViewToggles view={sourceView} driver={driver} onChange={onSourceViewChange} aspect={aspect} onAspect={setAspect} />}
        {audio && <AudioToggle title={title} audio={audio} />}
        {run && <RunButton title={title} run={run} />}
      </>}
    </>}>
      <span className="panel-title">{grip && <span className="row-grip" aria-label="Move the video row" {...grip} title="Drag to move the video row up or down">⠿</span>}<TvIcon className="panel-icon" /><span>{title}</span></span>
    </PanelBar></header>
    <div className="screen" ref={screenRef} onClick={() => { if (audio && !audio.on) audio.onToggle() }} onDoubleClick={document.fullscreenEnabled ? toggleFullscreen : undefined}>
      {/* Over the top of the picture; a double-click in it is no full screen request. */}
      {selecting && <div className="source-menu" role="group" aria-label="Select source" onDoubleClick={(event) => event.stopPropagation()}>
        <span className="source-menu-title">Choose a media for the source TV:</span>
        {sourceMenu?.content}
      </div>}
      {encodedSource && <ScreenCanvas screen={SOURCE_SCREEN} title={title} driver={driver} driverName={driverName} pixels={pixels}
        displayMode={SOURCE_TV_VIEW.displayMode} colorMode={SOURCE_TV_VIEW.colorMode} decoding={SOURCE_TV_VIEW.decoding} signal={signal} onEncoder={onConnectEncoder} onFps={setScreenFps} onNotes={setNotes} onFormat={setDetectedFormat} onCompositeView={setCompositeOk} onSync={setSync} />}
      {isOriginal && stillUrl
        ? <div className="bitmap-source" hidden={encodedSource}><img src={stillUrl} alt={sourceLabel} onLoad={(event) => onMediaSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} /></div>
        : isOriginal && sourceUrl && onSourceVideo
          ? <SourceVideo onVideo={onSourceVideo} onSize={onMediaSize} hidden={encodedSource} />
          : isOriginal
            ? <div className="no-signal"><b>NO SOURCE</b><span>Open the source menu to pick a preset, enter a link or open a video</span></div>
            : valid && screen && view && onConnectRenderer
            ? <ScreenCanvas screen={screen} title={title} driver={driver} driverName={driverName} pixels={pixels} displayMode={view.displayMode} colorMode={view.colorMode}
              decoding={view.decoding} signal={signal} onConnect={onConnectRenderer} onEncoder={onConnectEncoder} onFps={setScreenFps} onNotes={setNotes} onFormat={setDetectedFormat} onCompositeView={setCompositeOk} onSync={setSync} />
            : <div className="no-signal"><b>STANDBY</b><span>{idleHint}</span></div>}

      {(isOriginal || valid) && rasterCursor && <RasterCursor point={rasterCursor} ratio={ASPECT_RATIO[aspect]} />}
    </div>

    <div className="format-overlay">
      {isOriginal
        ? (sourceUrl ? (encodedSource ? sourceLabel.replace(/\s*(\n|$)/, ` → ${driver.formatLabel}${screenFps !== null ? ` · ${screenFps.toFixed(1)} fps` : ''}$1`) : sourceLabel) : `No source · ${driver.formatLabel}`)
        : [[`${screen?.output.toUpperCase() ?? ''} · ${detectedFormat ?? driver.formatLabel}`, valid && screenFps !== null ? `${screenFps.toFixed(1)} fps` : null].filter(Boolean).join(' · '),
          firmware].filter(Boolean).join('\n')}
    </div>
    {notesOpen && <StandardNotesDialog title={title} driver={driver} sync={sync} notes={notes} onClose={() => setNotesOpen(false)} />}
  </section>
}
