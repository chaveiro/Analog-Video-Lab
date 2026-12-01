import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type DragEvent, type HTMLAttributes, type ReactNode, type SetStateAction } from 'react'
import './App.css'
import { erasedEeprom, type AvrRun, type CoreRunState, type FirmwareCore } from './avr-emulator/avrRuntime'
import { cancelConversion, convertToStandardMp4 } from './media'
import { attachVideoSource, isHlsUrl, isImageUrl, loadSourcePresets, localPathFileName, parseMediaUrl, type SourcePreset } from './videoSource'
import { SourcePresetSelect } from './SourcePresetSelect'
import { loadImagePixels } from './sourceRaster'
import { videoDriver } from './video-driver/videoStandard'
import { FirmwareEmulatorPanel } from './panels/FirmwareEmulatorPanel'
import type { UiFps } from './panels/FirmwareStatus'
import { ScopePanel, type ScopeCursor } from './panels/ScopePanel'
import { AboutPanel, DancingLogo } from './panels/AboutPanel'
import { VideoPanel, type ConnectRenderer, type PanelView } from './panels/VideoPanel'
import type { PanelChrome } from './panels/panelChrome'

/** The documentation (Markdown and pictures) loads only when opened. */
const DocumentationPanel = lazy(() => import('./panels/DocumentationPanel').then((module) => ({ default: module.DocumentationPanel })))

/** Page sections the user can reorder by dragging their header. */
type SectionId = 'videos' | 'emulator' | 'scope'
const SECTION_DRAG_TYPE = 'application/x-pal-lab-section'

/** Mute / unmute the source player (a DOM element, outside React state). */
function setMuted(video: HTMLVideoElement, muted: boolean) {
  video.muted = muted
}

/** An on/off ☰ menu setting remembered in this browser's local storage (on unless stored as 'off'). */
function useStoredFlag(key: string): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [on, setOn] = useState(() => {
    try { return localStorage.getItem(key) !== 'off' } catch { return true }
  })
  useEffect(() => {
    try { localStorage.setItem(key, on ? 'on' : 'off') } catch { /* storage unavailable */ }
  }, [key, on])
  return [on, setOn]
}

function moveSection(order: SectionId[], dragged: SectionId, target: SectionId, after: boolean): SectionId[] {
  if (dragged === target) return order
  const rest = order.filter((id) => id !== dragged)
  const index = rest.indexOf(target) + (after ? 1 : 0)
  return [...rest.slice(0, index), dragged, ...rest.slice(index)]
}

function App() {
  const [encoderHex, setEncoderHex] = useState('')
  const [decoderHex, setDecoderHex] = useState('')
  const [encoderEeprom, setEncoderEeprom] = useState(erasedEeprom)
  const [decoderEeprom, setDecoderEeprom] = useState(erasedEeprom)
  /** EEPROM contents held by the running AVRs (null while the firmware is not running). */
  const [runningEeprom, setRunningEeprom] = useState<Record<FirmwareCore, Uint8Array> | null>(null)
  const [sourceUrl, setSourceUrl] = useState('')
  const [sourceLabel, setSourceLabel] = useState('')
  /** Preset links for the link box (public/config/sources.json). */
  const [sourcePresets, setSourcePresets] = useState<SourcePreset[]>([])
  /** The original panel's player: plays the source and is sampled for the firmware. */
  const [sourceVideo, setSourceVideo] = useState<HTMLVideoElement | null>(null)
  const [avrRun, setAvrRun] = useState<AvrRun | null>(null)
  const [status, setStatus] = useState('Loading default Intel HEX firmware…')
  const [conversionProgress, setConversionProgress] = useState(0)
  const [converting, setConverting] = useState(false)
  /** Synchronous guards: a second click arrives before React re-renders. */
  const convertingRef = useRef(false)
  const cancelledRef = useRef(false)
  const [emulatorOpen, setEmulatorOpen] = useState(true)
  const [firmwareRunning, setFirmwareRunning] = useState<CoreRunState>({ encoder: false, decoder: false })
  /** Frame point under the scope cursor while hovering (cross on the original picture). */
  const [scopeCursor, setScopeCursor] = useState<ScopeCursor | null>(null)
  /** Latest source frame shown by the scope, readouts and output canvases (live while a video plays). */
  const [sourcePixels, setSourcePixels] = useState<Uint8ClampedArray | null>(null)
  const [droppedFrames, setDroppedFrames] = useState(0)
  const [droppedCycles, setDroppedCycles] = useState(0)
  const [panelViews, setPanelViews] = useState<Record<'encoded' | 'decoded', PanelView>>({
    encoded: { displayMode: 'tv', colorMode: 'color' },
    decoded: { displayMode: 'tv', colorMode: 'color' },
  })
  const [menuOpen, setMenuOpen] = useState(false)
  /** The link box is shown only after "Load Url" is clicked. */
  const [linkOpen, setLinkOpen] = useState(false)
  const [scopeOpen, setScopeOpen] = useState(true)
  /** Full-height panel over the page, opened from the ☰ menu (one at a time). */
  const [overlay, setOverlay] = useState<'about' | 'documentation' | null>(null)
  const [sectionOrder, setSectionOrder] = useState<SectionId[]>(['videos', 'emulator', 'scope'])
  const [dropTarget, setDropTarget] = useState<{ id: SectionId; after: boolean } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [expandedPanel, setExpandedPanel] = useState<'original' | 'encoded' | 'decoded' | null>(null)
  const [uiFps, setUiFps] = useState<UiFps>(25)
  const workerRef = useRef<Worker | null>(null)
  const sourcePixelsRef = useRef<Uint8ClampedArray | null>(null)
  /** The source player was muted by the autoplay fallback (not by the user). */
  const autoMutedRef = useRef(false)
  /** ☰ Sound: play the source with sound (remembered across reloads); the player's mute button sets it too. */
  const [soundOn, setSoundOn] = useStoredFlag('analog-video-lab:sound')
  const soundRef = useRef(soundOn)
  /** ☰ Auto-load source: show the first preset when the page opens. */
  const [autoLoad, setAutoLoad] = useStoredFlag('analog-video-lab:auto-load')
  /** ☰ Auto-start emulators: start both firmware cores once their HEX files are loaded. */
  const [autoStart, setAutoStart] = useStoredFlag('analog-video-lab:auto-start')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const linkInputRef = useRef<HTMLInputElement>(null)
  const uiFpsRef = useRef(uiFps)
  const connectRenderer = useCallback<ConnectRenderer>((panel, port) => {
    workerRef.current?.postMessage({ type: 'renderer', panel, port }, [port])
  }, [])

  useEffect(() => { uiFpsRef.current = uiFps }, [uiFps])

  useEffect(() => {
    Promise.all([
      fetch('firmware/encoder.hex').then((r) => r.text()),
      fetch('firmware/decoder.hex').then((r) => r.text()),
    ]).then(async ([e, d]) => {
      setEncoderHex(e)
      setDecoderHex(d)
      setStatus('Default standard firmware ready')
    }).catch(() => setStatus('Default firmware unavailable'))
  }, [])

  /** Load a firmware HEX; a running core is reprogrammed and reset (its EEPROM is kept). */
  const setFirmwareHex = (kind: FirmwareCore, text: string, label: string) => {
    if (kind === 'encoder') setEncoderHex(text); else setDecoderHex(text)
    if (workerRef.current) {
      workerRef.current.postMessage({ type: 'firmware', core: kind, hex: text })
      setStatus(`${label} loaded · running ${kind} reprogrammed and reset`)
    } else {
      setStatus(`${label} selected`)
    }
  }

  const selectDefaultFirmware = async (kind: FirmwareCore) => {
    const text = await fetch(`firmware/${kind}.hex`).then((response) => response.text())
    setFirmwareHex(kind, text, `Default ${kind} firmware`)
  }

  const readUpload = async (file: File, kind: FirmwareCore) => {
    setFirmwareHex(kind, await file.text(), `${kind} firmware ${file.name}`)
  }

  /** Write the edited EEPROM of `core` into the running AVR. */
  const applyEeprom = (core: FirmwareCore) => {
    const bytes = core === 'encoder' ? encoderEeprom : decoderEeprom
    workerRef.current?.postMessage({ type: 'eeprom', core, eeprom: [...bytes] })
    setRunningEeprom((current) => current && { ...current, [core]: bytes })
    setStatus(`${core} EEPROM applied to the running AVR`)
  }

  const setSource = async (file: File) => {
    if (convertingRef.current) return
    convertingRef.current = true
    cancelledRef.current = false
    setConverting(true)
    if (sourceUrl.startsWith('blob:')) URL.revokeObjectURL(sourceUrl)
    setAvrRun(null)
    const format = `${videoDriver.rasterWidth}×${videoDriver.rasterHeight}`
    setStatus(`Converting ${file.name} to ${videoDriver.name} ${format}/${videoDriver.frameRate}p…`)
    setConversionProgress(0)
    try {
      const mp4 = await convertToStandardMp4(file, videoDriver, setConversionProgress)
      setSourceUrl(URL.createObjectURL(mp4))
      setSourceLabel(`MP4 · ${format} · ${videoDriver.frameRate} fps`)
      setStatus(`Media converted to ${videoDriver.name} ${format} MP4`)
    } catch (error) {
      setSourceUrl('')
      setSourceLabel('')
      setConversionProgress(0)
      setStatus(cancelledRef.current
        ? `Conversion of ${file.name} cancelled`
        : error instanceof Error ? error.message : `Media conversion failed: ${String(error)}`)
    } finally {
      convertingRef.current = false
      setConverting(false)
    }
  }

  /** Show a still image, or play a remote video or HLS (.m3u8) link directly; frames are scaled to the raster when sampled.
   *  Returns whether a source was loaded. */
  const setSourceLink = (text: string, presets: SourcePreset[] = sourcePresets): boolean => {
    // Typed local paths cannot be read by a page: open the file picker so the user selects that file.
    const localName = localPathFileName(text)
    if (localName !== null) {
      setStatus(`Browsers cannot open typed paths — select ${localName || 'the file'} in the dialog, or drop it on the toolbar`)
      fileInputRef.current?.click()
      return false
    }
    const url = parseMediaUrl(text)
    if (!url) {
      setStatus('Enter an http(s) video, .m3u8 or image link, or a local file path')
      return false
    }
    if (sourceUrl.startsWith('blob:')) URL.revokeObjectURL(sourceUrl)
    setAvrRun(null)
    setSourceUrl(url.href)
    const preset = presets.find((entry) => entry.url === url.href)
    const image = isImageUrl(url.href)
    const kind = image ? 'Still image' : isHlsUrl(url.href) ? 'HLS stream' : 'Video link'
    // Two lines (preset, then kind / host / raster); the label is plain text, shown with `white-space: pre-line`.
    setSourceLabel(`${preset ? `${preset.group} · ${preset.label} · ` : ''} ${videoDriver.rasterWidth}×${videoDriver.rasterHeight} \n ${kind}: ${url.hostname}`)
    setStatus(`${image ? 'Showing' : 'Playing'} ${preset?.label ?? url.hostname}`)
    return true
  }

  /** Preset dropdown: put the link in the link box and load it. */
  const pickPreset = (url: string, presets?: SourcePreset[]) => {
    if (linkInputRef.current) linkInputRef.current.value = url
    setSourceLink(url, presets)
  }
  // Stable callback for the memoized dropdown; it calls the latest `pickPreset`.
  const pickPresetRef = useRef(pickPreset)
  useEffect(() => { pickPresetRef.current = pickPreset })
  const selectPreset = useCallback((url: string) => pickPresetRef.current(url), [])
  /** Entry being shown, selected in the dropdown ('' for a typed link, a file or no source). */
  const selectedPresetUrl = useMemo(
    () => sourcePresets.some((preset) => preset.url === sourceUrl) ? sourceUrl : '',
    [sourcePresets, sourceUrl],
  )
  /** Default source: the first config entry, loaded as if picked in the dropdown, unless a source was already
   *  chosen or ☰ Auto-load source is off. */
  const loadDefaultSourceRef = useRef((presets: SourcePreset[]) => { if (autoLoad && !sourceUrl && !convertingRef.current) pickPreset(presets[0].url, presets) })
  useEffect(() => { loadDefaultSourceRef.current = (presets: SourcePreset[]) => { if (autoLoad && !sourceUrl && !convertingRef.current) pickPreset(presets[0].url, presets) } })

  // Preset links from the config; the first one (e.g. a test card) becomes the default picture.
  useEffect(() => {
    let cancelled = false
    loadSourcePresets().then((presets) => {
      if (cancelled) return
      setSourcePresets(presets)
      if (presets[0]) loadDefaultSourceRef.current(presets)
    })
    return () => { cancelled = true }
  }, [])

  const ensureWorker = (): Worker | null => {
    if (workerRef.current) return workerRef.current
    if (!encoderHex || !decoderHex) {
      setStatus('Firmware HEX not loaded')
      setEmulatorOpen(true)
      return null
    }

    const worker = new Worker(new URL('./avr-emulator/signalWorker.ts', import.meta.url), { type: 'module' })
    workerRef.current = worker
    worker.onerror = (event) => {
      setFirmwareRunning({ encoder: false, decoder: false })
      setAvrRun(null)
      setRunningEeprom(null)
      setStatus(`Firmware worker error: ${event.message || 'unknown worker failure'}`)
      setEmulatorOpen(true)
    }
    worker.onmessage = (event: MessageEvent) => {
      const message = event.data as { type: 'snapshot'; snapshot: AvrRun; droppedFrames: number; running: CoreRunState }
      if (message.type !== 'snapshot') return
      setAvrRun(message.snapshot)
      setDroppedFrames(message.droppedFrames)
      setDroppedCycles(message.snapshot.droppedCycles)
      setFirmwareRunning(message.running)
      // Ask for the next snapshot only after this one has been rendered (two frames: commit, then canvas draws),
      // so snapshots never queue up faster than the UI can draw them.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (workerRef.current === worker) worker.postMessage({ type: 'ack' })
      }))
    }
    worker.postMessage({
      type: 'configure',
      encoderHex,
      decoderHex,
      encoderEeprom: [...encoderEeprom],
      decoderEeprom: [...decoderEeprom],
    })
    setRunningEeprom({ encoder: encoderEeprom, decoder: decoderEeprom })
    worker.postMessage({ type: 'fps', fps: uiFps })
    if (sourcePixelsRef.current) {
      const transfer = sourcePixelsRef.current.slice()
      worker.postMessage({ type: 'source', pixels: transfer.buffer }, [transfer.buffer])
    }
    return worker
  }

  /** Start or pause one core, or both when `core` is omitted. A paused core keeps its state. */
  const toggleFirmware = (core?: FirmwareCore) => {
    const running = core ? firmwareRunning[core] : firmwareRunning.encoder || firmwareRunning.decoder
    const worker = running ? workerRef.current : ensureWorker()
    if (!worker) return
    worker.postMessage({ type: running ? 'stop' : 'start', core })
    setFirmwareRunning((current) => core ? { ...current, [core]: !running } : { encoder: !running, decoder: !running })
    if (!running) setEmulatorOpen(true)
    const name = core ? `${core[0].toUpperCase()}${core.slice(1)}` : 'Emulators (encoder + decoder)'
    setStatus(running ? `${name} paused · state kept` : `${name} running`)
  }

  // ☰ Auto-start emulators: once per page load, when both default HEX files have arrived.
  const autoStartedRef = useRef(false)
  const autoStartRef = useRef(() => undefined as void)
  useEffect(() => { autoStartRef.current = () => { if (autoStart && !workerRef.current) toggleFirmware() } })
  useEffect(() => {
    if (autoStartedRef.current || !encoderHex || !decoderHex) return
    autoStartedRef.current = true
    autoStartRef.current()
  }, [encoderHex, decoderHex])

  /** Stop both cores and discard their state; the next start reloads firmware and EEPROM. */
  const resetFirmware = () => {
    workerRef.current?.postMessage({ type: 'reset' })
    workerRef.current?.terminate()
    workerRef.current = null
    setFirmwareRunning({ encoder: false, decoder: false })
    setAvrRun(null)
    setRunningEeprom(null)
    setStatus('Emulators reset · firmware and EEPROM reload on the next start')
  }

  // Snapshot rate only: the firmware keeps running in real time in the worker.
  useEffect(() => {
    workerRef.current?.postMessage({ type: 'fps', fps: uiFps })
  }, [uiFps])

  useEffect(() => {
    let cancelled = false
    let lastSample = 0

    // No source yet: nothing to sample (the default source comes from the config presets).
    if (!sourceUrl) return

    // Still frame: an image link (e.g. a test card).
    if (isImageUrl(sourceUrl)) {
      loadImagePixels(sourceUrl, videoDriver).then((pixels) => {
        if (cancelled) return
        if (!pixels) setStatus('Cannot read the image pixels: load error, or the link does not allow cross-origin (CORS) access')
        setSourcePixels(pixels)
        if (pixels) {
          const retained = pixels.slice()
          const transfer = pixels.slice()
          sourcePixelsRef.current = retained
          workerRef.current?.postMessage({ type: 'source', pixels: transfer.buffer }, [transfer.buffer])
        }
      })
      return () => { cancelled = true }
    }

    const video = sourceVideo
    if (!video) return () => { cancelled = true }
    const detach = attachVideoSource(video, sourceUrl, (message) => setStatus(message))
    const sampleCanvas = document.createElement('canvas')
    sampleCanvas.width = videoDriver.rasterWidth
    sampleCanvas.height = videoDriver.rasterHeight
    const context = sampleCanvas.getContext('2d', { willReadFrequently: true })

    let lastFrameTime = -1
    const sample = (now: number) => {
      if (cancelled) return
      // Sample new video frames at the frame rate, capped by the UI refresh rate.
      const interval = 1000 / Math.min(videoDriver.frameRate, uiFpsRef.current)
      if (now - lastSample >= interval && context && video.readyState >= 2 && video.currentTime !== lastFrameTime) {
        try {
          context.drawImage(video, 0, 0, videoDriver.rasterWidth, videoDriver.rasterHeight)
          const pixels = context.getImageData(0, 0, videoDriver.rasterWidth, videoDriver.rasterHeight).data
          sourcePixelsRef.current = pixels
          setSourcePixels(pixels)
          const transfer = pixels.slice()
          workerRef.current?.postMessage({ type: 'source', pixels: transfer.buffer }, [transfer.buffer])
        } catch {
          setStatus('Cannot read video pixels: the link does not allow cross-origin (CORS) access')
          return
        }
        lastFrameTime = video.currentTime
        lastSample = now
      }
      requestAnimationFrame(sample)
    }

    // A new source follows the Sound setting (picking it is a click, so sound is usually allowed).
    setMuted(video, !soundRef.current)
    autoMutedRef.current = false
    video.play().catch((error: unknown) => {
      // Autoplay with sound is blocked until the user has interacted with the page: play muted so the
      // firmware still gets frames; the first click or key press on the page unmutes it.
      if (cancelled || !(error instanceof DOMException && error.name === 'NotAllowedError') || video.muted) return
      video.muted = true
      autoMutedRef.current = true
      video.play().then(() => setStatus('Playing muted until you click the page (browser autoplay rule)')).catch(() => undefined)
    })
    requestAnimationFrame(sample)
    return () => {
      cancelled = true
      video.pause()
      detach()
    }
  }, [sourceUrl, sourceVideo])

  useEffect(() => () => workerRef.current?.terminate(), [])

  // The first click or key press after the autoplay fallback muted the source turns the sound on; the
  // player's own mute button switches the Sound setting.
  useEffect(() => {
    const video = sourceVideo
    if (!video) return
    const unmute = () => {
      if (!autoMutedRef.current) return
      autoMutedRef.current = false
      video.muted = false
    }
    const follow = () => { if (!autoMutedRef.current) setSoundOn(!video.muted) }
    document.addEventListener('pointerdown', unmute, true)
    document.addEventListener('keydown', unmute, true)
    video.addEventListener('volumechange', follow)
    return () => {
      document.removeEventListener('pointerdown', unmute, true)
      document.removeEventListener('keydown', unmute, true)
      video.removeEventListener('volumechange', follow)
    }
  }, [sourceVideo, setSoundOn])

  // Sound setting: apply it to the player.
  useEffect(() => {
    soundRef.current = soundOn
    if (!sourceVideo) return
    autoMutedRef.current = false
    setMuted(sourceVideo, !soundOn)
  }, [soundOn, sourceVideo])

  // Close the ☰ menu on outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenuOpen(false) }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  const menuAction = (action: () => void) => () => { action(); setMenuOpen(false) }
  const panelViewProps = (panel: 'encoded' | 'decoded') => ({
    view: panelViews[panel],
    onViewChange: (view: PanelView) => setPanelViews((views) => ({ ...views, [panel]: view })),
  })

  /** Header props that make a section draggable. */
  const dragHandle = (id: SectionId): HTMLAttributes<HTMLElement> => ({
    draggable: true,
    title: 'Drag to move this panel up or down',
    onDragStart: (event) => {
      event.dataTransfer.setData(SECTION_DRAG_TYPE, id)
      event.dataTransfer.effectAllowed = 'move'
    },
    onDragEnd: () => setDropTarget(null),
  })

  /** Section props: accepts a dragged section and drops it before or after this one. */
  const dropZone = (id: SectionId, className: string): HTMLAttributes<HTMLElement> => {
    const after = (event: DragEvent<HTMLElement>) => {
      const rect = event.currentTarget.getBoundingClientRect()
      return event.clientY > rect.top + rect.height / 2
    }
    const marker = dropTarget?.id === id ? (dropTarget.after ? ' drop-after' : ' drop-before') : ''
    return {
      className: className + marker,
      onDragOver: (event) => {
        if (!event.dataTransfer.types.includes(SECTION_DRAG_TYPE)) return
        event.preventDefault()
        const isAfter = after(event)
        setDropTarget((target) => target?.id === id && target.after === isAfter ? target : { id, after: isAfter })
      },
      onDragLeave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget((target) => target?.id === id ? null : target)
      },
      onDrop: (event) => {
        const dragged = event.dataTransfer.getData(SECTION_DRAG_TYPE) as SectionId
        if (!dragged) return
        event.preventDefault()
        // Read the pointer position now: the event target is gone when the state updater runs.
        const isAfter = after(event)
        setSectionOrder((order) => moveSection(order, dragged, id, isAfter))
        setDropTarget(null)
      },
    }
  }

  /** Drop zone, drag handle and close action of a movable panel. */
  const chrome = (id: SectionId, className: string, onClose: () => void): PanelChrome => ({
    sectionProps: dropZone(id, className),
    headerProps: dragHandle(id),
    onClose,
  })

  const sections: Record<SectionId, ReactNode> = {
    videos: <section key="videos" {...dropZone('videos', 'panels')}>
      <VideoPanel title="Original" variant="original" onSourceVideo={setSourceVideo} sourceUrl={sourceUrl} sourceLabel={sourceLabel} pixels={sourcePixels} avrRun={avrRun} expanded={expandedPanel === 'original'} onToggleExpanded={() => setExpandedPanel((current) => current === 'original' ? null : 'original')} rasterCursor={scopeOpen && scopeCursor ? videoDriver.rasterPosition(scopeCursor.line, scopeCursor.u) : null} headerProps={dragHandle('videos')} />
      <VideoPanel title="Encoded" variant="encoded" sourceUrl={sourceUrl} sourceLabel={sourceLabel} pixels={sourcePixels} avrRun={avrRun} {...panelViewProps('encoded')} onConnectRenderer={connectRenderer} expanded={expandedPanel === 'encoded'} onToggleExpanded={() => setExpandedPanel((current) => current === 'encoded' ? null : 'encoded')} headerProps={dragHandle('videos')} />
      <VideoPanel title="Decoded" variant="decoded" sourceUrl={sourceUrl} sourceLabel={sourceLabel} pixels={sourcePixels} avrRun={avrRun} {...panelViewProps('decoded')} onConnectRenderer={connectRenderer} expanded={expandedPanel === 'decoded'} onToggleExpanded={() => setExpandedPanel((current) => current === 'decoded' ? null : 'decoded')} headerProps={dragHandle('videos')} />
    </section>,

    emulator: emulatorOpen && <FirmwareEmulatorPanel key="emulator" {...chrome('emulator', 'page-panel firmware-emulator-panel', () => setEmulatorOpen(false))}
      avrRun={avrRun} running={firmwareRunning} onToggle={toggleFirmware} onReset={resetFirmware}
      uiFps={uiFps} onUiFpsChange={setUiFps} droppedFrames={droppedFrames} droppedCycles={droppedCycles}
      hex={{ encoder: encoderHex, decoder: decoderHex }}
      onSelectDefault={selectDefaultFirmware}
      onUpload={readUpload}
      eeprom={{ encoder: encoderEeprom, decoder: decoderEeprom }}
      onEepromChange={(core, bytes) => (core === 'encoder' ? setEncoderEeprom : setDecoderEeprom)(bytes)}
      runningEeprom={runningEeprom}
      onApplyEeprom={applyEeprom} />,

    scope: scopeOpen && <ScopePanel key="scope" {...chrome('scope', 'page-panel scope-panel', () => { setScopeOpen(false); setScopeCursor(null) })}
      pixels={sourcePixels} avrRun={avrRun} onCursor={setScopeCursor} />,
  }

  return <main>
    <header className="topbar"><div><button className="mark" aria-label="About" onClick={() => setOverlay('about')}><DancingLogo className="mark-logo" still label="Analog Video Lab logo" /></button><div><h1>Analog TV Video Lab</h1><p>Analyzer · Encoder Decoder · AVR Emulation</p></div></div>
      {/* Remounted per message, so its fade-out (5 s, CSS) restarts. */}
      <div className="status" key={status} role="status"><i />{status}</div>
      <div className="app-menu" ref={menuRef}>
        <button className="config-menu" aria-label="Menu" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>☰</button>
        {menuOpen && <div className="menu-popup" role="menu">
          <button role="menuitemcheckbox" aria-checked={emulatorOpen} onClick={menuAction(() => setEmulatorOpen((open) => !open))}>Firmware emulator</button>
          <button role="menuitemcheckbox" aria-checked={scopeOpen} onClick={menuAction(() => setScopeOpen((open) => !open))}>Scope</button>
          <button role="menuitemcheckbox" aria-checked={soundOn} title="Play the source with sound (remembered in this browser)" onClick={menuAction(() => setSoundOn((on) => !on))}>Sound</button>
          <button role="menuitemcheckbox" aria-checked={autoLoad} title="Show the first preset link when the page opens (remembered in this browser)" onClick={menuAction(() => setAutoLoad((on) => !on))}>Auto-load source</button>
          <button role="menuitemcheckbox" aria-checked={autoStart} title="Start the encoder and decoder emulators when the page opens (remembered in this browser)" onClick={menuAction(() => setAutoStart((on) => !on))}>Auto-start emulators</button>
          <button role="menuitemcheckbox" aria-checked={overlay === 'documentation'} onClick={menuAction(() => setOverlay((open) => open === 'documentation' ? null : 'documentation'))}>Documentation</button>
          <button role="menuitemcheckbox" aria-checked={overlay === 'about'} onClick={menuAction(() => setOverlay((open) => open === 'about' ? null : 'about'))}>About</button>
        </div>}
      </div>
    </header>

    {overlay === 'about' && <AboutPanel onClose={() => setOverlay(null)} />}
    {overlay === 'documentation' && <Suspense fallback={null}><DocumentationPanel onClose={() => setOverlay(null)} /></Suspense>}

    {/* Presets first; "Load Url" opens the link box, "Open" a file. A file can be dropped anywhere on the toolbar. */}
    <div className="toolbar" onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }} onDrop={(event) => {
      const file = event.dataTransfer.files[0]
      if (!file || convertingRef.current) return
      event.preventDefault()
      setSource(file)
    }}>
      <SourcePresetSelect presets={sourcePresets} value={selectedPresetUrl} disabled={converting} onSelect={selectPreset} />
      {linkOpen
        ? <form className="source-link" onSubmit={(event) => {
          event.preventDefault()
          if (setSourceLink(new FormData(event.currentTarget).get('link')?.toString() ?? '')) setLinkOpen(false)
        }} onKeyDown={(event) => { if (event.key === 'Escape') setLinkOpen(false) }}>
          <button type="submit" className="load" disabled={converting}>Load</button>
          <input ref={linkInputRef} name="link" type="text" autoFocus disabled={converting} defaultValue={sourceUrl.startsWith('blob:') ? '' : sourceUrl}
            placeholder="Video / .m3u8 / image link or local path" aria-label="Video link" />
          <button type="button" className="close" aria-label="Close the link box" title="Close (Esc)" onClick={() => setLinkOpen(false)}>×</button>
        </form>
        : <button className="source-button" disabled={converting} title="Enter a video, .m3u8 or image link" onClick={() => setLinkOpen(true)}>Load Url</button>}
      <button className="source-button" disabled={converting} title="Open a local video file (or drop one on the toolbar)" onClick={() => fileInputRef.current?.click()}>Open</button>
      <input ref={fileInputRef} type="file" hidden disabled={converting} accept="video/*,.avi,.mp4,.mkv,.mov" onChange={(e) => { if (e.target.files?.[0]) setSource(e.target.files[0]); e.target.value = '' }} />
      {converting && <div className="transport"><span>Converting {Math.round(conversionProgress * 100)}%</span>
        <button className="cancel" onClick={() => { cancelledRef.current = true; cancelConversion() }}>Cancel</button></div>}
      {firmwareRunning.encoder || firmwareRunning.decoder || avrRun
        ? <button className="run" onClick={resetFirmware} title="Reset both firmware cores (firmware and EEPROM reload on the next start); pause each core from the Firmware Emulator panel">↺ Reset Emulators</button>
        : <button className="run" onClick={() => toggleFirmware()} title="Start both firmware cores (encoder and decoder)">▶ Start Emulators</button>}
    </div>

    {sectionOrder.map((id) => sections[id])}
  </main>
}

export default App
