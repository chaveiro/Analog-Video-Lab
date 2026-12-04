import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type DragEvent, type HTMLAttributes, type ReactNode, type SetStateAction } from 'react'
import './App.css'
import { cancelConversion, convertToStandardMp4 } from './media'
import { attachVideoSource, isHlsUrl, isImageUrl, loadSourcePresets, localPathFileName, parseMediaUrl, type SourcePreset } from './videoSource'
import { SourcePresetSelect } from './SourcePresetSelect'
import { loadImagePixels } from './sourceRaster'
import { DEFAULT_VIDEO_DRIVER, videoDriverFor } from './video-driver/videoStandard'
import { chainTimelines, SOURCE } from './lab/labConfig'
import { DEFAULT_FIRMWARE, firmwareEntry } from './lab/manifests'
import { storedFirmware, useLabRuntime } from './lab/useLabRuntime'
import { audioPanels, defaultAudible, makesSoundPath, useLabAudio } from './lab/useLabAudio'
import { FirmwareEmulatorPanel } from './panels/FirmwareEmulatorPanel'
import { FirmwarePanel } from './panels/FirmwarePanel'
import type { UiFps } from './panels/FirmwareStatus'
import { ScopePanel, type ScopeCursor, type ScopeTrace } from './panels/ScopePanel'
import { AboutPanel, DancingLogo } from './panels/AboutPanel'
import { TvIcon, VideoPanel, type PanelView } from './panels/VideoPanel'
import type { PanelChrome } from './panels/panelChrome'

/** The documentation (Markdown and pictures) loads only when opened. */
const DocumentationPanel = lazy(() => import('./panels/DocumentationPanel').then((module) => ({ default: module.DocumentationPanel })))

/** Page sections the user can reorder by dragging their header. */
type SectionId = 'videos' | 'firmware' | 'emulator' | 'scope'
const SECTION_DRAG_TYPE = 'application/x-pal-lab-section'
/** Scope trace colours of the TV screens, in screen order (the source trace is white). */
const TRACE_COLORS = ['#50e3c2', '#ff8c42', '#c792ea', '#ffd166', '#7aa2f7']
const DEFAULT_VIEW: PanelView = { displayMode: 'tv', colorMode: 'color' }
/** tv1..tv5 -> 1..5, for screen order. */
const tvNumber = (output: string) => Number(output.slice(2)) || 0

/** Page-link parameters, after the `#` of the address (`#firmware=phasor&open=all`): changing them does not ask the
 *  server for another page. */
const LINK_PARAMS = new URLSearchParams(window.location.hash.replace(/^#/, ''))
/** Firmware folder named by the page link (`#firmware=<folder>`); the parameters turn '+' into a space, and folder
 *  names have no spaces, so `#firmware=v41-encoder+decoder` works unescaped. */
const LINK_REQUEST = LINK_PARAMS.get('firmware')?.trim().replaceAll(' ', '+') || null
/** That folder when it exists: it loads and starts at once, with only its TV screens shown (nothing is stored). */
const LINK_FIRMWARE = LINK_REQUEST && firmwareEntry(LINK_REQUEST) ? LINK_REQUEST : null

/** Panels the page link opens (`#open=firmware,emulator,scope,source,documentation,about`, or `all` for the four
 *  page panels), whatever the stored settings or a `#firmware=` link say; nothing is stored. */
const OPEN_ALIASES: Record<string, string[]> = {
  all: ['firmware', 'emulator', 'scope', 'source'],
  mcu: ['emulator'],
  docs: ['documentation'],
}
const LINK_OPEN = new Set((LINK_PARAMS.get('open') ?? '').split(',')
  .map((name) => name.trim().toLowerCase()).filter(Boolean).flatMap((name) => OPEN_ALIASES[name] ?? [name]))
/** Initially shown: forced by `#open=`, else hidden by a `#firmware=` link, else shown. */
const linkShows = (panel: string) => LINK_OPEN.has(panel) || !LINK_FIRMWARE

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

/** Last source link loaded in this browser (preset or typed; files cannot be reopened, so they are not kept). */
const SOURCE_KEY = 'analog-video-lab:source'
const storedSource = (): string | null => {
  try { return localStorage.getItem(SOURCE_KEY) } catch { return null }
}
const storeSource = (url: string) => {
  try { localStorage.setItem(SOURCE_KEY, url) } catch { /* storage unavailable */ }
}

/** Which panels are heard (panel id → on), remembered in this browser so a reload starts with the same sound. */
const AUDIBLE_KEY = 'analog-video-lab:audible'
const storedAudible = (): Record<string, boolean> => {
  try {
    const value = JSON.parse(localStorage.getItem(AUDIBLE_KEY) ?? '{}') as unknown
    return value && typeof value === 'object' ? value as Record<string, boolean> : {}
  } catch { return {} }
}

/** Move `dragged` to drop slot `slot` of the shown sections (slot i = before shown[i], the last one = at the end);
 *  closed sections keep their place in the order. */
function moveToSlot(order: SectionId[], shown: SectionId[], dragged: SectionId, slot: number): SectionId[] {
  const before = shown.slice(slot).find((id) => id !== dragged)
  const rest = order.filter((id) => id !== dragged)
  const index = before ? rest.indexOf(before) : rest.length
  return [...rest.slice(0, index), dragged, ...rest.slice(index)]
}

function App() {
  const [sourceUrl, setSourceUrl] = useState('')
  const [sourceLabel, setSourceLabel] = useState('')
  /** Preset links for the link box (public/config/sources.json). */
  const [sourcePresets, setSourcePresets] = useState<SourcePreset[]>([])
  /** The original panel's player: plays the source and is sampled for the firmware. */
  const [sourceVideo, setSourceVideo] = useState<HTMLVideoElement | null>(null)
  const [status, setStatus] = useState('Loading firmware…')
  const [conversionProgress, setConversionProgress] = useState(0)
  const [converting, setConverting] = useState(false)
  /** Synchronous guards: a second click arrives before React re-renders. */
  const convertingRef = useRef(false)
  const cancelledRef = useRef(false)
  const [emulatorOpen, setEmulatorOpen] = useState(linkShows('emulator'))
  const [firmwareOpen, setFirmwareOpen] = useState(linkShows('firmware'))
  /** Frame point under the scope cursor while hovering (cross on the original picture). */
  const [scopeCursor, setScopeCursor] = useState<ScopeCursor | null>(null)
  /** Latest source frame shown by the scope, readouts and output canvases (live while a video plays). */
  const [sourcePixels, setSourcePixels] = useState<Uint8ClampedArray | null>(null)
  /** View of each TV screen, by program id. */
  const [panelViews, setPanelViews] = useState<Record<string, PanelView>>({})
  const [menuOpen, setMenuOpen] = useState(false)
  /** The link box is shown only after "Load Url" is clicked. */
  const [linkOpen, setLinkOpen] = useState(false)
  const [scopeStored, setScopeStored] = useStoredFlag('analog-video-lab:scope')
  /** Scope shown by the page link (`#open=scope`: true; a `#firmware=` link: false) instead of the stored setting,
   *  which stays untouched until the user switches the Scope from the ☰ menu or its ×. */
  const [scopeLinkOverride, setScopeLinkOverride] = useState<boolean | null>(
    LINK_OPEN.has('scope') ? true : LINK_FIRMWARE ? false : null)
  const scopeOpen = scopeLinkOverride ?? scopeStored
  const setScopeOpen = (open: boolean) => {
    setScopeLinkOverride(null)
    setScopeStored(open)
  }
  /** Full-height panel over the page, opened from the ☰ menu (one at a time). */
  const [overlay, setOverlay] = useState<'about' | 'documentation' | null>(
    LINK_OPEN.has('about') ? 'about' : LINK_OPEN.has('documentation') ? 'documentation' : null)
  const [sectionOrder, setSectionOrder] = useState<SectionId[]>(['firmware', 'emulator', 'videos', 'scope'])
  /** Section being dragged by its header, and the drop slot under the pointer (see `moveToSlot`). */
  const [dragging, setDragging] = useState<SectionId | null>(null)
  const [dropSlot, setDropSlot] = useState<number | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  /** Source TV shown (closed, it stays on the page hidden: its player keeps feeding the firmware); the source
   *  controls of the toolbar are shown with it. Hidden at first when the page link names a firmware. */
  const [sourceOpen, setSourceOpen] = useState(linkShows('source'))
  /** TV screens closed with their ×, by output (tv1..tv5); reopened from the toolbar TV buttons. */
  const [closedTvs, setClosedTvs] = useState<Record<string, boolean>>({})
  const [uiFps, setUiFps] = useState<UiFps>(25)
  const sourcePixelsRef = useRef<Uint8ClampedArray | null>(null)
  /** The source player was muted by the autoplay fallback (not by the user). */
  const autoMutedRef = useRef(false)
  /** ☰ Sound: play the source with sound (remembered across reloads); the player's mute button sets it too. */
  const [soundOn, setSoundOn] = useStoredFlag('analog-video-lab:sound')
  const soundRef = useRef(soundOn)
  /** ☰ Auto-load source: show the first preset when the page opens. */
  const [autoLoad, setAutoLoad] = useStoredFlag('analog-video-lab:auto-load')
  /** ☰ Auto-start emulators: start the loaded firmware's emulators when the page opens. */
  const [autoStart, setAutoStart] = useStoredFlag('analog-video-lab:auto-start')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const linkInputRef = useRef<HTMLInputElement>(null)
  const uiFpsRef = useRef(uiFps)

  /** The loaded firmware and its emulators (one AVR board per program). */
  /** The MCU emulator panel shows CPU stats (the boards' CPU state is only taken then). */
  const [cpuStats, setCpuStats] = useState(false)
  const lab = useLabRuntime({ setStatus, uiFps, cpuStats: emulatorOpen && cpuStats, sourcePixelsRef })
  const { loaded, snapshot, running } = lab
  const driverName = loaded?.lab.videoDriver ?? DEFAULT_VIDEO_DRIVER
  const driver = videoDriverFor(driverName)
  const anyRunning = Object.values(running).some(Boolean)
  /** TV screens: one per program, in screen order (tv1, tv2, ...). */
  const screens = useMemo(() => [...(loaded?.lab.programs ?? [])].sort((a, b) => tvNumber(a.output) - tvNumber(b.output)), [loaded?.lab])
  const postSourceRef = useRef(lab.postSource)
  const connectRendererRef = useRef(lab.connectRenderer)
  useEffect(() => {
    postSourceRef.current = lab.postSource
    connectRendererRef.current = lab.connectRenderer
  })
  const connectRenderer = useCallback((screen: string, port: MessagePort) => connectRendererRef.current(screen, port), [])

  /** Sound per panel (SOURCE or a program id): the source audio through the firmware's audio stages. */
  const [audible, setAudible] = useState<Record<string, boolean>>(storedAudible)
  useEffect(() => {
    try { localStorage.setItem(AUDIBLE_KEY, JSON.stringify(audible)) } catch { /* storage unavailable */ }
  }, [audible])
  /** The scope shows audio traces (keeps the audio chains running even when muted). */
  const [scopeAudio, setScopeAudio] = useState(false)
  const { readAudio } = useLabAudio({ video: sourceVideo, lab: loaded?.lab, snapshot, driver, audible, sound: soundOn, scopeAudio: scopeOpen && scopeAudio })
  const withAudio = useMemo(() => audioPanels(loaded?.lab), [loaded?.lab])
  const panelAudio = (panel: string) => withAudio.has(panel) ? {
    on: audible[panel] ?? defaultAudible(panel, loaded?.lab),
    onToggle: () => {
      const on = !(audible[panel] ?? defaultAudible(panel, loaded?.lab))
      // One panel is heard at a time: unmuting one mutes the others (no doubled sound).
      setAudible(on ? Object.fromEntries([...withAudio].map((each) => [each, each === panel])) : { ...audible, [panel]: false })
      // ☰ Sound mutes the player that feeds every panel: switching a panel on switches it on too.
      if (on) setSoundOn(true)
    },
  } : undefined

  /** No click or key press on the page yet: browsers hold sound back until then (autoplay rule). */
  const [awaitingGesture, setAwaitingGesture] = useState(() => !(navigator.userActivation?.hasBeenActive ?? false))
  useEffect(() => {
    if (!awaitingGesture) return
    const done = () => setAwaitingGesture(false)
    document.addEventListener('pointerdown', done, true)
    document.addEventListener('keydown', done, true)
    return () => {
      document.removeEventListener('pointerdown', done, true)
      document.removeEventListener('keydown', done, true)
    }
  }, [awaitingGesture])
  /** A screen would be heard now: the source video (always heard without an audio firmware), or a TV screen whose
   *  sound is on and that has sound (the source's audio through its boards, or a running board that makes sound). */
  const heard = (panel: string) => audible[panel] ?? defaultAudible(panel, loaded?.lab)
  const wantsSound = soundOn && (
    (sourceVideo !== null && (!withAudio.has(SOURCE) || heard(SOURCE)))
    || screens.some((program) => withAudio.has(program.id) && heard(program.id)
      && (sourceVideo !== null || (makesSoundPath(loaded?.lab, program) && running[program.id]))))

  useEffect(() => { uiFpsRef.current = uiFps }, [uiFps])

  // A firmware folder named in the page URL (`#firmware=<folder>`, e.g. `#firmware=phasor`) loads and starts at once;
  // otherwise the firmware chosen last in this browser (or the default one) loads when the page opens, and ☰ Auto-start
  // emulators starts it.
  const loadFirmwareRef = useRef(lab.loadFirmware)
  const autoStartRef = useRef(autoStart)
  useEffect(() => {
    loadFirmwareRef.current = lab.loadFirmware
    autoStartRef.current = autoStart
  })
  const initialLoadRef = useRef(false)
  useEffect(() => {
    if (initialLoadRef.current) return
    initialLoadRef.current = true
    const stored = storedFirmware()
    const requested = LINK_REQUEST
    const load = loadFirmwareRef.current
    void (async () => {
      if (requested) {
        // The boards chosen last in this browser apply if it was this firmware; the link's firmware is not stored.
        const boards = stored?.folder === requested ? stored.boards : {}
        if (!LINK_FIRMWARE) setStatus(`Firmware "${requested}" from the page link not found: loading the last one used`)
        else if (await load(requested, boards, true, false)) return
      }
      if (stored && firmwareEntry(stored.folder) && await load(stored.folder, stored.boards, autoStartRef.current)) return
      if (DEFAULT_FIRMWARE) await load(DEFAULT_FIRMWARE, {}, autoStartRef.current)
    })()
  }, [])

  const setSource = async (file: File) => {
    if (convertingRef.current) return
    convertingRef.current = true
    cancelledRef.current = false
    setConverting(true)
    if (sourceUrl.startsWith('blob:')) URL.revokeObjectURL(sourceUrl)
    const format = `${driver.rasterWidth}×${driver.rasterHeight}`
    setStatus(`Converting ${file.name} to ${driver.name} ${format}/${driver.frameRate}p…`)
    setConversionProgress(0)
    try {
      const mp4 = await convertToStandardMp4(file, driver, setConversionProgress)
      setSourceUrl(URL.createObjectURL(mp4))
      setSourceLabel(`MP4 · ${format} · ${driver.frameRate} fps`)
      setStatus(`Media converted to ${driver.name} ${format} MP4`)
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
    setSourceUrl(url.href)
    storeSource(url.href)
    const preset = presets.find((entry) => entry.url === url.href)
    const image = isImageUrl(url.href)
    const kind = image ? 'Still image' : isHlsUrl(url.href) ? 'HLS stream' : 'Video link'
    // Two lines (preset, then kind / host / raster); the label is plain text, shown with `white-space: pre-line`.
    setSourceLabel(`${preset ? `${preset.group} · ${preset.label} · ` : ''} ${driver.rasterWidth}×${driver.rasterHeight} \n ${kind}: ${url.hostname}`)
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
  /** Default source: the link loaded last in this browser, else the first config entry, loaded as if picked in the
   *  dropdown, unless a source was already chosen or ☰ Auto-load source is off. */
  const loadDefaultSource = (presets: SourcePreset[]) => {
    const url = storedSource() ?? presets[0]?.url
    if (url && autoLoad && !sourceUrl && !convertingRef.current) pickPreset(url, presets)
  }
  const loadDefaultSourceRef = useRef(loadDefaultSource)
  useEffect(() => { loadDefaultSourceRef.current = loadDefaultSource })

  // Preset links from the config; then the default source (the last link used, or the first preset).
  useEffect(() => {
    let cancelled = false
    loadSourcePresets().then((presets) => {
      if (cancelled) return
      setSourcePresets(presets)
      loadDefaultSourceRef.current(presets)
    })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    let lastSample = 0

    // A new source starts from no frame, as when the page opens (the default grey picture): until its first frame
    // arrives, the screens, the scope and the firmware do not keep the previous source's last frame.
    if (sourcePixelsRef.current) {
      sourcePixelsRef.current = null
      setSourcePixels(null)
      postSourceRef.current(null)
    }

    // No source yet: nothing to sample (the default source comes from the config presets).
    if (!sourceUrl) return

    // Still frame: an image link (e.g. a test card).
    if (isImageUrl(sourceUrl)) {
      loadImagePixels(sourceUrl, driver).then((pixels) => {
        if (cancelled) return
        if (!pixels) setStatus('Cannot read the image pixels: load error, or the link does not allow cross-origin (CORS) access')
        setSourcePixels(pixels)
        if (pixels) {
          sourcePixelsRef.current = pixels.slice()
          postSourceRef.current(pixels)
        }
      })
      return () => { cancelled = true }
    }

    const video = sourceVideo
    if (!video) return () => { cancelled = true }
    const detach = attachVideoSource(video, sourceUrl, (message) => setStatus(message))
    const sampleCanvas = document.createElement('canvas')
    sampleCanvas.width = driver.rasterWidth
    sampleCanvas.height = driver.rasterHeight
    const context = sampleCanvas.getContext('2d', { willReadFrequently: true })

    let lastFrameTime = -1
    const sample = (now: number) => {
      if (cancelled) return
      // Sample new video frames at the frame rate, capped by the UI refresh rate.
      const interval = 1000 / Math.min(driver.frameRate, uiFpsRef.current)
      if (now - lastSample >= interval && context && video.readyState >= 2 && video.currentTime !== lastFrameTime) {
        try {
          context.drawImage(video, 0, 0, driver.rasterWidth, driver.rasterHeight)
          const pixels = context.getImageData(0, 0, driver.rasterWidth, driver.rasterHeight).data
          sourcePixelsRef.current = pixels
          setSourcePixels(pixels)
          postSourceRef.current(pixels)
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
  }, [sourceUrl, sourceVideo, driver])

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
  /** Show / hide a video panel. */
  const toggleSourceTv = () => setSourceOpen(!sourceOpen)
  const toggleTv = (program: { output: string }) =>
    setClosedTvs((closed) => ({ ...closed, [program.output]: !closed[program.output] }))
  const openScreens = screens.filter((program) => !closedTvs[program.output])

  /** Scope traces: the source, then the signal of every TV screen (the mux chain from the source to it); none while
   *  the scope is closed. */
  const traces = useMemo((): ScopeTrace[] => scopeOpen ? [
    { id: SOURCE, label: 'Source TV', color: '#dce7e4', chain: [], valid: true, audio: sourceVideo !== null && withAudio.has(SOURCE) },
    ...screens.map((program, index) => ({
      id: program.id,
      label: program.title,
      color: TRACE_COLORS[index % TRACE_COLORS.length],
      chain: chainTimelines(snapshot, program),
      valid: snapshot?.boards[program.id]?.valid ?? false,
      audio: (sourceVideo !== null || makesSoundPath(loaded?.lab, program)) && withAudio.has(program.id),
    })),
  ] : [], [scopeOpen, screens, snapshot, sourceVideo, withAudio, loaded?.lab])

  /** Header props that make a section draggable. */
  const dragHandle = (id: SectionId): HTMLAttributes<HTMLElement> => ({
    draggable: true,
    title: 'Drag to move this panel up or down',
    onDragStart: (event) => {
      event.dataTransfer.setData(SECTION_DRAG_TYPE, id)
      event.dataTransfer.effectAllowed = 'move'
      setDragging(id)
    },
    onDragEnd: () => {
      setDragging(null)
      setDropSlot(null)
    },
  })

  /** Sections on the page, in order; a drop slot (gap) sits before each one and after the last. */
  const shown = sectionOrder.filter((id) => ({ videos: true, firmware: firmwareOpen, emulator: emulatorOpen, scope: scopeOpen })[id])
  /** A slot right before or after the dragged section would not move it. */
  const movesTo = (slot: number) => dragging !== null && shown[slot] !== dragging && shown[slot - 1] !== dragging
  const dropAt = (slot: number | null) => {
    if (dragging && slot !== null && movesTo(slot)) setSectionOrder((order) => moveToSlot(order, shown, dragging, slot))
    setDragging(null)
    setDropSlot(null)
  }
  const dropAtRef = useRef(dropAt)
  useEffect(() => { dropAtRef.current = dropAt })
  // Released away from the slots and sections (e.g. below the last slot): the highlighted slot still takes it.
  useEffect(() => {
    if (!dragging) return
    const onDragOver = (event: globalThis.DragEvent) => {
      if (event.dataTransfer?.types.includes(SECTION_DRAG_TYPE)) event.preventDefault()
    }
    const onDrop = (event: globalThis.DragEvent) => {
      if (event.defaultPrevented) return
      event.preventDefault()
      dropAtRef.current(dropSlot)
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [dragging, dropSlot])
  /** Drag-over / drop handlers for slot `slot` (a function: a section's slot depends on the pointer's half). */
  const slotEvents = (slotOf: (event: DragEvent<HTMLElement>) => number): HTMLAttributes<HTMLElement> => ({
    onDragOver: (event) => {
      if (!dragging || !event.dataTransfer.types.includes(SECTION_DRAG_TYPE)) return
      event.preventDefault()
      const slot = slotOf(event)
      setDropSlot(movesTo(slot) ? slot : null)
    },
    onDrop: (event) => {
      if (!dragging) return
      event.preventDefault()
      dropAt(slotOf(event))
    },
  })
  /** The gap before shown section `slot`: shows a line where the dragged section can go. */
  const dropSlotLine = (slot: number) => <div key={`slot-${slot}`} aria-hidden="true"
    className={`drop-slot${movesTo(slot) ? ' possible' : ''}${dropSlot === slot ? ' target' : ''}`} {...slotEvents(() => slot)} />

  /** Section props: dropping on a section's upper half puts the dragged one before it, on the lower half after it. */
  const dropZone = (id: SectionId, className: string): HTMLAttributes<HTMLElement> => ({
    className,
    ...slotEvents((event) => {
      const rect = event.currentTarget.getBoundingClientRect()
      return shown.indexOf(id) + (event.clientY > rect.top + rect.height / 2 ? 1 : 0)
    }),
  })

  /** Drop zone, drag handle and close action of a movable panel. */
  const chrome = (id: SectionId, className: string, onClose: () => void): PanelChrome => ({
    sectionProps: dropZone(id, className),
    headerProps: dragHandle(id),
    onClose,
  })

  const sections: Record<SectionId, ReactNode> = {
    videos: <section key="videos" {...dropZone('videos', 'panels')} style={{ '--columns': Math.max(1, Math.min(3, (sourceOpen ? 1 : 0) + openScreens.length)) } as CSSProperties}>
      <VideoPanel title="Source TV" driver={driver} driverName={driverName} onSourceVideo={setSourceVideo} sourceUrl={sourceUrl} sourceLabel={sourceLabel} pixels={sourcePixels} audio={sourceVideo ? panelAudio(SOURCE) : undefined} onClose={toggleSourceTv} closed={!sourceOpen} rasterCursor={scopeOpen && scopeCursor ? driver.rasterPosition(scopeCursor.line, scopeCursor.u) : null} headerProps={dragHandle('videos')} />
      {openScreens.map((program) => {
        const upstream = program.chain.map((id) => loaded?.lab.programs.find((each) => each.id === id)?.name ?? id)
        return <VideoPanel key={`${loaded?.lab.entry.folder}:${program.id}`} title={program.title} driver={driver} driverName={driverName}
          screen={{ id: program.id, chain: [...program.chain, program.id], output: program.output }} valid={snapshot?.boards[program.id]?.valid ?? false}
          idleHint={`Run ${program.name}${upstream.length ? ` (fed by ${upstream.join(' → ')})` : ''} to show its ${program.output.toUpperCase()} output`}
          sourceUrl={sourceUrl} sourceLabel={sourceLabel} pixels={sourcePixels}
          view={panelViews[program.id] ?? DEFAULT_VIEW} onViewChange={(view) => setPanelViews((views) => ({ ...views, [program.id]: view }))}
          audio={sourceVideo || makesSoundPath(loaded?.lab, program) ? panelAudio(program.id) : undefined}
          onConnectRenderer={connectRenderer} onClose={() => toggleTv(program)}
          rasterCursor={scopeOpen && scopeCursor ? driver.screenPosition(scopeCursor.line, scopeCursor.u, (panelViews[program.id] ?? DEFAULT_VIEW).displayMode) : null} headerProps={dragHandle('videos')} />
      })}
    </section>,

    firmware: firmwareOpen && <FirmwarePanel key="firmware" {...chrome('firmware', 'page-panel firmware-panel', () => setFirmwareOpen(false))} runtime={lab} />,

    emulator: emulatorOpen && <FirmwareEmulatorPanel key="emulator" {...chrome('emulator', 'page-panel firmware-emulator-panel', () => setEmulatorOpen(false))}
      lab={loaded?.lab ?? null} driver={driver} snapshot={snapshot} running={running} onToggle={lab.toggle} onReset={lab.reset}
      uiFps={uiFps} onUiFpsChange={setUiFps} droppedFrames={lab.droppedFrames} onCpuStats={setCpuStats} />,

    scope: scopeOpen && <ScopePanel key="scope" {...chrome('scope', 'page-panel scope-panel', () => { setScopeOpen(false); setScopeCursor(null) })}
      driver={driver} traces={traces} pixels={sourcePixels} onCursor={setScopeCursor} readAudio={readAudio} onShowAudio={setScopeAudio} />,
  }

  return <main>
    <header className="topbar"><div><button className="mark" aria-label="About" onClick={() => setOverlay('about')}><DancingLogo className="mark-logo" still label="Analog Video Lab logo" /></button><div><h1>Analog TV Video Lab</h1><p>TV Simulator · Osciloscope · MCU Emulator · AV Processor</p></div></div>
      {/* Remounted per message, so its fade-out (5 s, CSS) restarts. */}
      <div className="status" key={status} role="status"><i />{status}</div>
      <div className="app-menu" ref={menuRef}>
        {/* Any click or key press on the page lets the sound play (this button is only the hint where to click). */}
        {awaitingGesture && wantsSound && <button className="sound-hint" title="The browser holds the sound back until the page is clicked" onClick={() => setAwaitingGesture(false)}>
          <b aria-hidden="true">🔇</b><span>Click to enable sound</span></button>}
        <button className="config-menu" aria-label="Menu" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>☰</button>
        {menuOpen && <div className="menu-popup" role="menu">
          <button role="menuitemcheckbox" aria-checked={firmwareOpen} onClick={menuAction(() => setFirmwareOpen((open) => !open))}>Firmware</button>
          <button role="menuitemcheckbox" aria-checked={emulatorOpen} onClick={menuAction(() => setEmulatorOpen((open) => !open))}>MCU Emulator</button>
          <button role="menuitemcheckbox" aria-checked={scopeOpen} onClick={menuAction(() => setScopeOpen(!scopeOpen))}>Scope</button>
          <button role="menuitemcheckbox" aria-checked={soundOn} title="Play the source with sound (remembered in this browser)" onClick={menuAction(() => setSoundOn((on) => !on))}>Sound</button>
          <button role="menuitemcheckbox" aria-checked={autoLoad} title="Show the last link used (else the first preset) when the page opens (remembered in this browser)" onClick={menuAction(() => setAutoLoad((on) => !on))}>Auto-load source</button>
          <button role="menuitemcheckbox" aria-checked={autoStart} title="Start the loaded firmware's emulators when the page opens (remembered in this browser)" onClick={menuAction(() => setAutoStart((on) => !on))}>Auto-start emulators</button>
          <button role="menuitemcheckbox" aria-checked={overlay === 'documentation'} onClick={menuAction(() => setOverlay((open) => open === 'documentation' ? null : 'documentation'))}>Documentation</button>
          <button role="menuitemcheckbox" aria-checked={overlay === 'about'} onClick={menuAction(() => setOverlay((open) => open === 'about' ? null : 'about'))}>About</button>
        </div>}
      </div>
    </header>

    {overlay === 'about' && <AboutPanel onClose={() => setOverlay(null)} />}
    {overlay === 'documentation' && <Suspense fallback={null}><DocumentationPanel onClose={() => setOverlay(null)} onAbout={() => setOverlay('about')} /></Suspense>}

    {/* Source TV button and presets first; "Load Url" opens the link box, "Open" a file. A file can be dropped anywhere on the toolbar. */}
    <div className="toolbar" onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }} onDrop={(event) => {
      const file = event.dataTransfer.files[0]
      if (!file || convertingRef.current) return
      event.preventDefault()
      setSource(file)
    }}>
      <button className="tv-toggle" aria-pressed={sourceOpen} aria-label="Source TV" title={sourceOpen ? 'Hide the Source TV and the source controls' : 'Show the Source TV and the source controls'} onClick={toggleSourceTv}><TvIcon /></button>
      {sourceOpen && <>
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
        : <button className="source-button" disabled={converting} title="Enter a video, .m3u8 or image link" onClick={() => setLinkOpen(true)}>Url</button>}
      <button className="source-button" disabled={converting} title="Open a local video file (or drop one on the toolbar)" onClick={() => fileInputRef.current?.click()}>File</button>
      </>}
      <input ref={fileInputRef} type="file" hidden disabled={converting} accept="video/*,.avi,.mp4,.mkv,.mov" onChange={(e) => { if (e.target.files?.[0]) setSource(e.target.files[0]); e.target.value = '' }} />
      {converting && <div className="transport"><span>Converting {Math.round(conversionProgress * 100)}%</span>
        <button className="cancel" onClick={() => { cancelledRef.current = true; cancelConversion() }}>Cancel</button></div>}
      {anyRunning || snapshot
        ? <button className="run" onClick={lab.reset} title="Reset every emulator (firmware and EEPROM reload on the next start); pause each one from the Firmware Emulator panel">↺ Reset Emulators</button>
        : <button className="run" disabled={!loaded} onClick={() => lab.start()} title="Start every emulator of the loaded firmware">▶ Start Emulators</button>}
      {screens.length > 0 && <div className="tv-toggles" role="group" aria-label="TV screens">
        {screens.map((program) => {
          const open = !closedTvs[program.output]
          return <button key={program.output} className="tv-toggle" aria-pressed={open}
            title={`${open ? 'Hide' : 'Show'} ${program.output.toUpperCase()}: ${program.title}`} onClick={() => toggleTv(program)}>
            <TvIcon /><span>{program.output.toUpperCase()}</span>
          </button>
        })}
      </div>}
    </div>

    {shown.flatMap((id, index) => [dropSlotLine(index), sections[id]])}
    {dropSlotLine(shown.length)}
  </main>
}

export default App
