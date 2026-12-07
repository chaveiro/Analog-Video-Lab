import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type DragEvent, type HTMLAttributes, type ReactNode, type SetStateAction } from 'react'
import './App.css'
import { cancelConversion, convertToStandardMp4 } from './media'
import { attachVideoSource, isHlsUrl, isImageUrl, loadSourcePresets, localPathFileName, parseMediaUrl, type SourcePreset } from './videoSource'
import { SourcePresetSelect } from './SourcePresetSelect'
import { loadImagePixels } from './sourceRaster'
import { round } from './math'
import { DEFAULT_UI_RATE, uiRateFps, uiRateOf, type UiRate } from './uiRate'
import { foreignSource } from './video-driver/foreignSource'
import { DEFAULT_VIDEO_DRIVER, videoDriverFor } from './video-driver/videoDrivers'
import { isCompositeDriver } from './video-driver/videoDriver'
import { chainTimelines, generatedPath, SOURCE } from './lab/labConfig'
import { DEFAULT_FIRMWARE, firmwareEntry } from './lab/manifests'
import { NO_FIRMWARE, storedChain, storedFirmware, useLabRuntime } from './lab/useLabRuntime'
import { useJoystickKeys } from './lab/useJoystickKeys'
import { useSourceEncoder } from './lab/useSourceEncoder'
import {
  DEFAULT_SECTION_ORDER, LINK_AUDIO, LINK_CHAIN, LINK_CLOSED, LINK_FIRMWARE, LINK_FPS, LINK_LAYOUT, LINK_MODE, LINK_OPEN, LINK_ORDER,
  LINK_REQUEST, LINK_SOURCE, LINK_VIEWS, linkShows, pageLink, type SectionId,
} from './pageLink'
import { audioPanels, defaultAudible, makesSoundPath, useLabAudio } from './lab/useLabAudio'
import { FirmwareEmulatorPanel } from './panels/FirmwareEmulatorPanel'
import { FirmwarePanel } from './panels/FirmwarePanel'
import { ScopePanel, type ScopeCursor, type ScopeTrace } from './panels/ScopePanel'
import { AboutPanel, DancingLogo } from './panels/AboutPanel'
import { StatusToast } from './panels/StatusToast'
import { ChipIcon, DocumentIcon, InfoIcon, LinkIcon, RunIcon, ScopeIcon, SoundIcon, TvIcon } from './panels/icons'
import { VideoPanel, type MediaShape, type PanelView } from './panels/VideoPanel'
import { sourceSignalOf, type SourceView } from './panels/sourceView'
import type { PanelChrome } from './panels/panelChrome'

/** The documentation (Markdown and pictures) loads only when opened. */
const DocumentationPanel = lazy(() => import('./panels/DocumentationPanel').then((module) => ({ default: module.DocumentationPanel })))

/** Page sections the user can reorder by dragging their header (the video row by its grip). */
const SECTION_DRAG_TYPE = 'application/x-pal-lab-section'
/** A TV screen dragged by its header to another place in the chain. */
const TV_DRAG_TYPE = 'application/x-avl-tv'
/** Scope trace colours of the TV screens, in screen order (the source trace is white). */
const TRACE_COLORS = ['#50e3c2', '#ff8c42', '#c792ea', '#ffd166', '#7aa2f7']
const DEFAULT_VIEW: PanelView = { displayMode: 'tv', colorMode: 'color', decoding: 'model' }
/** tv1..tvN -> 1..N, for screen order. */
const tvNumber = (output: string) => Number(output.slice(2)) || 0

/** Mute / unmute the source player (a DOM element, outside React state). */
function setMuted(video: HTMLVideoElement, muted: boolean) {
  video.muted = muted
}

/** An on/off ☰ menu setting remembered in this browser's local storage (on unless stored as 'off'). Opened from a
 *  page link: `initial` (default on), and nothing read or written. */
function useStoredFlag(key: string, initial = true): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [on, setOn] = useState(() => {
    if (LINK_MODE) return initial
    try { return localStorage.getItem(key) !== 'off' } catch { return true }
  })
  useEffect(() => {
    if (LINK_MODE) return
    try { localStorage.setItem(key, on ? 'on' : 'off') } catch { /* storage unavailable */ }
  }, [key, on])
  return [on, setOn]
}

/** Last source link loaded in this browser (preset or typed; files cannot be reopened, so they are not kept). */
const SOURCE_KEY = 'analog-video-lab:source'
const storedSource = (): string | null => {
  if (LINK_MODE) return null
  try { return localStorage.getItem(SOURCE_KEY) } catch { return null }
}
const storeSource = (url: string) => {
  if (LINK_MODE) return
  try { localStorage.setItem(SOURCE_KEY, url) } catch { /* storage unavailable */ }
}

/** Which panels are heard (panel id → on) and for which firmware (`LabConfig.entry.folder`, a chain's folders joined;
 *  `*` = whichever loads first: a page link's choice). Remembered in this browser so a reload starts with the same
 *  sound; another firmware starts from its defaults (a choice made for one, e.g. the Source TV heard with V41, would
 *  otherwise add a second heard panel to another, e.g. the Phasor's music). */
type Audible = { readonly firmware: string | null; readonly audible: Record<string, boolean> }
const AUDIBLE_KEY = 'analog-video-lab:audible'
const storedAudible = (): Audible => {
  if (LINK_MODE) return { firmware: '*', audible: LINK_AUDIO ? { [SOURCE]: LINK_AUDIO === SOURCE, [LINK_AUDIO]: LINK_AUDIO !== 'none' } : {} }
  try {
    const value = JSON.parse(localStorage.getItem(AUDIBLE_KEY) ?? '{}') as Partial<Audible> | null
    // Older entries (a plain panel map, no firmware) are dropped.
    return typeof value?.firmware === 'string' && value.audible && typeof value.audible === 'object'
      ? { firmware: value.firmware, audible: value.audible }
      : { firmware: null, audible: {} }
  } catch { return { firmware: null, audible: {} } }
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
  /** The last status message; `id` counts them, so the same message again shows the toast again. */
  const [status, setStatusEntry] = useState({ message: 'Loading firmware…', id: 0 })
  const setStatus = useCallback((message: string) => setStatusEntry((last) => ({ message, id: last.id + 1 })), [])
  const [conversionProgress, setConversionProgress] = useState(0)
  const [converting, setConverting] = useState(false)
  /** Synchronous guards: a second click arrives before React re-renders. */
  const convertingRef = useRef(false)
  const cancelledRef = useRef(false)
  const [emulatorOpen, setEmulatorOpen] = useState(linkShows('emulator'))
  const [firmwareOpen, setFirmwareOpen] = useState(linkShows('firmware'))
  /** The Firmware Loader's body (menu and details) is shown. */
  const [firmwareExpanded, setFirmwareExpanded] = useState(false)
  /** Frame point under the scope cursor while hovering (cross on the original picture). */
  const [scopeCursor, setScopeCursor] = useState<ScopeCursor | null>(null)
  /** Latest source frame shown by the scope, readouts and output canvases (live while a video plays). */
  const [sourcePixels, setSourcePixels] = useState<Uint8ClampedArray | null>(null)
  /** View of each TV screen, by program id. */
  const [panelViews, setPanelViews] = useState<Record<string, PanelView>>(LINK_VIEWS)
  const [menuOpen, setMenuOpen] = useState(false)
  /** The Source TV's Select source menu (presets, URL, File) is open over its picture. */
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false)
  /** The source a frame was read from (an image's pixels, or a video's first sampled frame): while it is the current
   *  source, the source plays. Until then the Select source button asks for attention, and the menu stays open. */
  const [liveUrl, setLiveUrl] = useState<string | null>(null)
  const sourceLive = sourceUrl !== '' && liveUrl === sourceUrl
  /** The source that failed to load (bad link, unreadable pixels, media or HLS error; '' = a file whose conversion
   *  failed): while it is the current source and nothing shows, the Select source button has a red border. */
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const sourceFailed = failedUrl === sourceUrl && !sourceLive
  const [scopeOpen, setScopeOpen] = useStoredFlag('analog-video-lab:scope', linkShows('scope'))
  /** Full-height panel over the page, opened from the ☰ menu (one at a time). */
  const [overlay, setOverlay] = useState<'about' | 'documentation' | null>(
    LINK_OPEN?.has('about') ? 'about' : LINK_OPEN?.has('documentation') ? 'documentation' : null)
  const [sectionOrder, setSectionOrder] = useState<SectionId[]>(LINK_LAYOUT ?? DEFAULT_SECTION_ORDER)
  /** Section being dragged by its header, and the drop slot under the pointer (see `moveToSlot`). */
  const [dragging, setDragging] = useState<SectionId | null>(null)
  const [dropSlot, setDropSlot] = useState<number | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  /** The video row. Where it starts on the page (CSS `--panels-top`, px from the page top) bounds the screens' height:
   *  kept up to date as what is above it changes (panels opened, moved or resized, the toolbar wrapping, the window). */
  const panelsRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const panels = panelsRef.current
    if (!panels) return
    const update = () => panels.style.setProperty('--panels-top', `${Math.round(panels.getBoundingClientRect().top + window.scrollY)}px`)
    const observer = new ResizeObserver(update)
    observer.observe(document.body)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [])
  /** Source TV shown. Closed, it stays on the page hidden while a firmware takes the source (its player feeds the
   *  boards), else it is unloaded (`sourceActive`). Remembered in this browser (closed stays closed after a reload);
   *  a page link says it instead. */
  const [sourceOpen, setSourceOpen] = useStoredFlag('analog-video-lab:source-tv', linkShows('source'))
  /** TV screens closed with their ×, by program id; reopened from the toolbar TV buttons. */
  const [closedTvs, setClosedTvs] = useState<Record<string, boolean>>(() => Object.fromEntries([...LINK_CLOSED].map((id) => [id, true])))
  /** UI refresh rate: the standard's field or frame rate, or a fixed one (a page link's `fps` asks for one). */
  const [uiRate, setUiRate] = useState<UiRate>(() => uiRateOf(LINK_FPS) ?? DEFAULT_UI_RATE)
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

  /** The loaded firmware and its emulators (one AVR board per program). */
  /** The MCU emulator panel shows CPU stats (the boards' CPU state is only taken then). */
  const [cpuStats, setCpuStats] = useState(false)
  /** How the source's composite is made (the Source TV's signal toggles; this session only). */
  const [sourceView, setSourceView] = useState<SourceView>({ encoder: null, colorMode: 'color' })
  /** The shape of the media loaded last (4:3 or 16:9, found by the Source TV): every screen takes it. */
  const [mediaShape, setMediaShape] = useState<MediaShape>({ aspect: '4:3' })
  const sourceSignal = sourceSignalOf(sourceView)
  /** The standard encoder's composite of the source, made once per frame for the boards and every screen. */
  const sourceEncoder = useSourceEncoder()
  const lab = useLabRuntime({ setStatus, uiRate, cpuStats: emulatorOpen && cpuStats, sourcePixelsRef, sourceSignal, connectEncoder: sourceEncoder.connect })
  const { loaded, snapshot, running } = lab
  // The loaded firmware's buttons, played from the keyboard (firmware.json keymap).
  useJoystickKeys(loaded?.lab ?? null, lab.setControls)
  /** The boards' standard: the loaded firmware's; without one, the Source TV encoder's (else the default). The TV
   *  screens, the scope and the UI refresh rate use it. */
  const driverName = loaded?.lab.videoDriver ?? sourceView.encoder ?? DEFAULT_VIDEO_DRIVER
  const driver = videoDriverFor(driverName)
  /** The source's standard: the Source TV encoder's (chosen on its own; the boards get its signal whatever their
   *  standard), else the boards' (signal model). The source is sampled on its raster. */
  const sourceDriverName = sourceView.encoder ?? driverName
  const sourceDriver = videoDriverFor(sourceDriverName)
  const sourceDriverRef = useRef(sourceDriver)
  useEffect(() => { sourceDriverRef.current = sourceDriver }, [sourceDriver])
  /** A still image source is loaded again on another source raster (a video is sampled on the current one). */
  const stillDriver = isImageUrl(sourceUrl) ? sourceDriver : null
  const uiFps = uiRateFps(uiRate, driver)
  const uiFpsRef = useRef(uiFps)
  useEffect(() => {
    // Right after a standard change the frame may still be on the previous raster: the encoder waits for the next one.
    if (sourceSignal === 'model' || (sourcePixels && sourcePixels.length !== sourceDriver.rasterWidth * sourceDriver.rasterHeight * 4)) return
    sourceEncoder.encode(sourceDriverName, sourcePixels, sourceSignal)
  }, [sourceEncoder, sourceDriverName, sourceDriver, sourcePixels, sourceSignal])
  /** A source made by another standard than the boards': the scope plots it on their time axis. */
  const foreign = useMemo(() => sourceSignal !== 'model' && sourceDriver !== driver && isCompositeDriver(sourceDriver) && isCompositeDriver(driver)
    ? foreignSource(sourceDriver, driver) : undefined, [sourceSignal, sourceDriver, driver])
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

  /** Sound per panel (SOURCE or a program id): the source audio through the firmware's audio stages; the stored
   *  choice applies only to the firmware it was made for. */
  const [audibleState, setAudibleState] = useState<Audible>(storedAudible)
  const firmwareKey = loaded?.lab.entry.folder ?? null
  const audible = useMemo(() => audibleState.firmware === firmwareKey || audibleState.firmware === '*' ? audibleState.audible : {},
    [audibleState, firmwareKey])
  const setAudible = useCallback((next: Record<string, boolean>) => setAudibleState({ firmware: firmwareKey, audible: next }), [firmwareKey])
  useEffect(() => {
    if (LINK_MODE || audibleState.firmware === null) return
    try { localStorage.setItem(AUDIBLE_KEY, JSON.stringify(audibleState)) } catch { /* storage unavailable */ }
  }, [audibleState])
  /** The scope shows audio traces (keeps the audio chains running even when muted). */
  const [scopeAudio, setScopeAudio] = useState(false)
  /** A program's video input is the source (its chain starts there): the boards need the source's frames, and an
   *  audio firmware its sound. */
  const sourceUsed = useMemo(() => loaded?.lab.programs.some((program) => program.manifest.input === SOURCE) ?? false, [loaded?.lab])
  /** The Source TV is loaded (its player plays and is sampled): shown, or needed by the firmware. Otherwise it is
   *  unloaded to save resources (also when the page opens with it hidden); its TV button loads it again. */
  const sourceActive = sourceOpen || sourceUsed
  const { readAudio } = useLabAudio({ video: sourceVideo, lab: loaded?.lab, snapshot, driver, audible, sound: soundOn, scopeAudio: scopeOpen && scopeAudio })
  const withAudio = useMemo(() => audioPanels(loaded?.lab), [loaded?.lab])
  // A page link naming the heard panel: that one only (the defaults would add another, e.g. a sound generator's).
  const linkAudioAppliedRef = useRef(false)
  useEffect(() => {
    if (!LINK_AUDIO || linkAudioAppliedRef.current || withAudio.size === 0) return
    linkAudioAppliedRef.current = true
    setAudible(Object.fromEntries([...withAudio].map((panel) => [panel, panel === LINK_AUDIO])))
  }, [withAudio, setAudible])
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

  // Firmware named in the page URL (`#firmware=<folder>` or a chain `#firmware=<a>,<b>`) loads and starts at once;
  // otherwise the firmware (chain) chosen last in this browser, or the default one, loads when the page opens, and
  // ☰ Auto-start emulators starts it.
  const loadChainRef = useRef(lab.loadChain)
  const autoStartRef = useRef(autoStart)
  useEffect(() => {
    loadChainRef.current = lab.loadChain
    autoStartRef.current = autoStart
  })
  const initialLoadRef = useRef(false)
  useEffect(() => {
    if (initialLoadRef.current) return
    initialLoadRef.current = true
    const stored = storedFirmware()
    const load = loadChainRef.current
    void (async () => {
      if (LINK_REQUEST) {
        // The link's chain, boards and TV order (nothing of this browser's memory; nothing stored).
        if (!LINK_FIRMWARE) setStatus(`Firmware "${LINK_REQUEST}" from the page link not found: loading the default one`)
        else if (await load(LINK_CHAIN, true, false, LINK_ORDER)) return
      }
      // The last firmware was unloaded (its last TV screen closed): the page opens without one.
      if (stored === NO_FIRMWARE) return
      if (stored && firmwareEntry(stored.folder)) {
        // The stored chain with its TV order; if that no longer fits, the chain as wired; if a chained folder is gone
        // or no longer fits, the first firmware alone.
        const chain = storedChain(stored)
        if (stored.order && await load(chain, autoStartRef.current, true, stored.order)) return
        if (stored.chain.length && await load(chain, autoStartRef.current)) return
        if (await load([{ folder: stored.folder, boards: stored.boards }], autoStartRef.current)) return
      }
      if (DEFAULT_FIRMWARE) await load([{ folder: DEFAULT_FIRMWARE, boards: {} }], autoStartRef.current)
    })()
  }, [setStatus])

  const setSource = async (file: File) => {
    if (convertingRef.current) return
    convertingRef.current = true
    cancelledRef.current = false
    setConverting(true)
    if (sourceUrl.startsWith('blob:')) URL.revokeObjectURL(sourceUrl)
    const format = `${sourceDriver.rasterWidth}×${sourceDriver.rasterHeight}`
    setStatus(`Converting ${file.name} to ${sourceDriver.name} ${format}/${round(sourceDriver.frameRate, 2)}p…`)
    setConversionProgress(0)
    try {
      const mp4 = await convertToStandardMp4(file, sourceDriver, setConversionProgress)
      setSourceUrl(URL.createObjectURL(mp4))
      setSourceLabel(`MP4 · ${format} · ${round(sourceDriver.frameRate, 2)} fps`)
      setStatus(`Media converted to ${sourceDriver.name} ${format} MP4`)
    } catch (error) {
      setSourceUrl('')
      setSourceLabel('')
      setConversionProgress(0)
      // A cancelled conversion is no failure.
      setFailedUrl(cancelledRef.current ? null : '')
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
    // The source already showing: nothing to reload (the effect below would not run again to close the menu).
    if (url.href === sourceUrl) {
      if (sourceLive) setSourceMenuOpen(false)
      return true
    }
    if (sourceUrl.startsWith('blob:')) URL.revokeObjectURL(sourceUrl)
    setSourceUrl(url.href)
    storeSource(url.href)
    const preset = presets.find((entry) => entry.url === url.href)
    const image = isImageUrl(url.href)
    const kind = image ? 'Still image' : isHlsUrl(url.href) ? 'HLS stream' : 'Video link'
    // Two lines (preset, then kind / host; the Source TV adds the standard's format), plain text shown with
    // `white-space: pre-line`.
    setSourceLabel(`${preset ? `${preset.group} · ${preset.label}` : ''}\n${kind}: ${url.hostname}`)
    setStatus(`${image ? 'Showing' : 'Playing'} ${preset?.label ?? url.hostname}`)
    return true
  }

  /** Preset dropdown: put the link in the link box and load it. */
  const pickPreset = (url: string, presets?: SourcePreset[]) => {
    if (linkInputRef.current) linkInputRef.current.value = url
    setSourceLink(url, presets)
  }
  // Stable callback for the memoized dropdown; it calls the latest `pickPreset` (the menu closes once it shows).
  const pickPresetRef = useRef(pickPreset)
  useEffect(() => { pickPresetRef.current = pickPreset })
  const selectPreset = useCallback((url: string) => pickPresetRef.current(url), [])
  /** Entry being shown, selected in the dropdown ('' for a typed link, a file or no source). */
  const selectedPresetUrl = useMemo(
    () => sourcePresets.some((preset) => preset.url === sourceUrl) ? sourceUrl : '',
    [sourcePresets, sourceUrl],
  )
  /** Default source, loaded as if picked in the dropdown unless a source was already chosen: a page link's `source`
   *  (a link without one loads none: its Source TV says NO SOURCE until one is picked), else, with ☰ Auto-load source
   *  on, the link loaded last in this browser or the first config entry. */
  const loadDefaultSource = (presets: SourcePreset[]) => {
    const url = LINK_MODE ? LINK_SOURCE : autoLoad ? storedSource() ?? presets[0]?.url : null
    if (url && !sourceUrl && !convertingRef.current) pickPreset(url, presets)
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
    /** The new source shows: the Select source menu closes (a failed one keeps it open). */
    const live = () => {
      setLiveUrl(sourceUrl)
      setSourceMenuOpen(false)
    }
    /** The new source failed: the Select source button turns red (until a source shows). */
    const failed = (message: string) => {
      setFailedUrl(sourceUrl)
      setStatus(message)
    }

    // No source yet, or the Source TV unloaded (hidden and not needed): nothing to sample.
    if (!sourceUrl || !sourceActive) return

    // Still frame: an image link (e.g. a test card), loaded again on another source standard's raster.
    if (stillDriver) {
      loadImagePixels(sourceUrl, stillDriver).then((pixels) => {
        if (cancelled) return
        if (!pixels) failed('Cannot read the image pixels: load error, or the link does not allow cross-origin (CORS) access')
        setSourcePixels(pixels)
        if (pixels) {
          sourcePixelsRef.current = pixels.slice()
          postSourceRef.current(pixels)
          live()
        }
      })
      return () => { cancelled = true }
    }

    const video = sourceVideo
    if (!video) return () => { cancelled = true }
    const detach = attachVideoSource(video, sourceUrl, failed)
    // A media error (bad link, unsupported format), also after it showed: nothing plays any more.
    const lost = () => {
      setLiveUrl(null)
      setFailedUrl(sourceUrl)
    }
    video.addEventListener('error', lost)
    const sampleCanvas = document.createElement('canvas')
    const context = sampleCanvas.getContext('2d', { willReadFrequently: true })

    let lastFrameTime = -1
    /** The source standard's raster changed: sample again at once, also a paused video. */
    let rasterChanged = false
    const sample = (now: number) => {
      if (cancelled) return
      // The source standard's raster (the Source TV's encoder choice changes it while the video plays on).
      const { rasterWidth: width, rasterHeight: height, frameRate } = sourceDriverRef.current
      if (sampleCanvas.width !== width || sampleCanvas.height !== height) {
        sampleCanvas.width = width
        sampleCanvas.height = height
        rasterChanged = true
      }
      // Sample new video frames at the frame rate, capped by the UI refresh rate.
      const interval = 1000 / Math.min(frameRate, uiFpsRef.current)
      if ((rasterChanged || (now - lastSample >= interval && video.currentTime !== lastFrameTime)) && context && video.readyState >= 2) {
        rasterChanged = false
        try {
          context.drawImage(video, 0, 0, width, height)
          const pixels = context.getImageData(0, 0, width, height).data
          sourcePixelsRef.current = pixels
          setSourcePixels(pixels)
          postSourceRef.current(pixels)
          if (lastFrameTime < 0) live()
        } catch {
          failed('Cannot read video pixels: the link does not allow cross-origin (CORS) access')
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
      video.removeEventListener('error', lost)
      video.pause()
      detach()
    }
  }, [sourceUrl, sourceVideo, stillDriver, setStatus, sourceActive])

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
  /** ☰ Copy link: the current set-up as a page link (see pageLink.ts), to the clipboard. */
  const copyLink = () => {
    // An unloaded Source TV (closed, no firmware takes the source) plays nothing: the link names no source and does
    // not make it the heard panel.
    const heardPanel = [...withAudio].find((panel) => (sourceActive || panel !== SOURCE) && heard(panel))
    const url = pageLink({
      links: loaded?.links ?? [],
      order: loaded?.order ?? null,
      open: [firmwareOpen && 'firmware', emulatorOpen && 'emulator', scopeOpen && 'scope', sourceOpen && 'source'].filter((name): name is string => Boolean(name)),
      closed: screens.filter((program) => closedTvs[program.id]).map((program) => program.id),
      source: sourceActive ? sourceUrl : '',
      views: Object.fromEntries(screens.flatMap((program) => panelViews[program.id] ? [[program.id, panelViews[program.id]]] : [])),
      audio: withAudio.size ? heardPanel ?? 'none' : null,
      layout: sectionOrder,
    })
    const local = sourceActive && sourceUrl.startsWith('blob:') ? ' (the local file is not in it)' : ''
    navigator.clipboard.writeText(url)
      .then(() => setStatus(`Link to this set-up copied${local}`))
      .catch(() => window.prompt('Copy this link', url))
  }
  /** Show / hide a video panel. */
  const toggleSourceTv = () => setSourceOpen((open) => !open)
  /** Toolbar "Load Firmware": the Firmware Loader, opened as the first panel of the page, scrolled to. */
  const openFirmwareLoader = () => {
    setFirmwareOpen(true)
    setFirmwareExpanded(true)
    setSectionOrder((order) => ['firmware', ...order.filter((id) => id !== 'firmware')])
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const toggleTv = (program: { id: string }) =>
    setClosedTvs((closed) => ({ ...closed, [program.id]: !closed[program.id] }))
  const openScreens = screens.filter((program) => !closedTvs[program.id])

  /** TV screen dragged by its header, and the place it would go (before / after a TV screen). */
  const [tvDrag, setTvDrag] = useState<string | null>(null)
  const [tvDrop, setTvDrop] = useState<{ id: string; after: boolean } | null>(null)
  /** Screen order with `dragged` put before / after `target` (dropped on itself: unchanged). */
  const movedOrder = (dragged: string, target: string, after: boolean) => {
    const ids = screens.map((program) => program.id)
    if (dragged === target) return ids
    const rest = ids.filter((id) => id !== dragged)
    const index = rest.indexOf(target) + (after ? 1 : 0)
    return [...rest.slice(0, index), dragged, ...rest.slice(index)]
  }
  /** The pointer went down on a header button (×, views, sound, full screen): a click, not a drag. */
  const headerButtonRef = useRef(false)
  /** Header props of a TV screen: drag it to another place in the chain. */
  const tvHandle = (id: string): HTMLAttributes<HTMLElement> => ({
    draggable: true,
    title: 'Drag to another place in the chain (each TV is then fed by the one on its left)',
    onPointerDown: (event) => { headerButtonRef.current = (event.target as HTMLElement).closest('button, select, input') !== null },
    onDragStart: (event) => {
      // The ⠿ grip moves the whole video row (its own drag); a header button is clicked, not dragged.
      if ((event.target as HTMLElement).closest('.row-grip')) return
      if (headerButtonRef.current) {
        event.preventDefault()
        return
      }
      event.dataTransfer.setData(TV_DRAG_TYPE, id)
      event.dataTransfer.effectAllowed = 'move'
      setTvDrag(id)
    },
    onDragEnd: () => {
      setTvDrag(null)
      setTvDrop(null)
    },
  })
  /** Drop props of a TV screen: its left half puts the dragged one before it, its right half after it. */
  const tvDropZone = (id: string): HTMLAttributes<HTMLElement> => {
    const side = (event: DragEvent<HTMLElement>) => {
      const rect = event.currentTarget.getBoundingClientRect()
      return event.clientX > rect.left + rect.width / 2
    }
    return {
      onDragOver: (event) => {
        if (!tvDrag || tvDrag === id || !event.dataTransfer.types.includes(TV_DRAG_TYPE)) return
        event.preventDefault()
        const after = side(event)
        setTvDrop((current) => current?.id === id && current.after === after ? current : { id, after })
      },
      onDrop: (event) => {
        if (!tvDrag || !event.dataTransfer.types.includes(TV_DRAG_TYPE)) return
        event.preventDefault()
        const order = movedOrder(tvDrag, id, side(event))
        setTvDrag(null)
        setTvDrop(null)
        if (order.join() === screens.map((program) => program.id).join()) return
        lab.reorderScreens(order)
      },
    }
  }

  /** Scope traces: the source (only while the Source TV is loaded: unloaded, there is no source signal), then the
   *  signal of every TV screen (the mux chain from the source to it); none while the scope is closed. */
  const traces = useMemo((): ScopeTrace[] => scopeOpen ? [
    ...(sourceActive ? [{ id: SOURCE, label: 'Source TV', color: '#dce7e4', chain: [], valid: true, audio: sourceVideo !== null }] : []),
    ...screens.map((program, index) => ({
      id: program.id,
      label: program.title,
      color: TRACE_COLORS[index % TRACE_COLORS.length],
      chain: chainTimelines(snapshot, program, driverName),
      valid: snapshot?.boards[program.id]?.valid ?? false,
      audio: (sourceVideo !== null || makesSoundPath(loaded?.lab, program)) && withAudio.has(program.id),
    })),
  ] : [], [scopeOpen, sourceActive, screens, snapshot, sourceVideo, withAudio, loaded?.lab, driverName])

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

  /** The Source TV's Select source menu, one labelled row each: Preset (dropdown), URL (text box, Load), File (Open).
   *  It closes once the chosen source shows (Esc closes it at once). */
  const sourceControls = <>
    <div className="source-preset">
      <span className="source-link-label">Preset</span>
      <SourcePresetSelect presets={sourcePresets} value={selectedPresetUrl} disabled={converting} onSelect={selectPreset} />
    </div>
    <form className="source-link" onSubmit={(event) => {
      event.preventDefault()
      setSourceLink(new FormData(event.currentTarget).get('link')?.toString() ?? '')
    }} onKeyDown={(event) => { if (event.key === 'Escape') setSourceMenuOpen(false) }}>
      <span className="source-link-label">URL</span>
      <input ref={linkInputRef} name="link" type="text" disabled={converting} defaultValue={sourceUrl.startsWith('blob:') ? '' : sourceUrl}
        placeholder="Video / .m3u8 / image link or local path" aria-label="Video link" />
      <button type="submit" className="load" disabled={converting}>Load</button>
    </form>
    <div className="source-file">
      <span className="source-link-label">File</span>
      <button className="source-button" disabled={converting} title="Open a local video file (or drop one on the toolbar)" onClick={() => fileInputRef.current?.click()}>Open</button>
    </div>
  </>

  const sections: Record<SectionId, ReactNode> = {
    videos: <section key="videos" ref={panelsRef} {...dropZone('videos', 'panels')} style={{ '--columns': Math.max(1, Math.min(3, (sourceOpen ? 1 : 0) + openScreens.length)) } as CSSProperties}>
      {/* A playing source always has a sound button: its panel's (audio firmware) or else the player's (☰ Sound).
          Hidden and not needed, it is not on the page at all (no player): see `sourceActive`. */}
      {sourceActive && <VideoPanel title="Source TV" driver={sourceDriver} driverName={sourceDriverName} onSourceVideo={setSourceVideo} sourceUrl={sourceUrl} sourceLabel={sourceLabel} pixels={sourcePixels} sourceView={sourceView} onSourceViewChange={setSourceView} mediaShape={mediaShape} onMediaShape={setMediaShape} onConnectEncoder={sourceEncoder.connect}
        sourceMenu={{ open: sourceMenuOpen, onToggle: () => setSourceMenuOpen((open) => !open), content: sourceControls, attention: !sourceLive, failed: sourceFailed }} audio={sourceVideo ? panelAudio(SOURCE) ?? { on: soundOn, onToggle: () => setSoundOn(!soundOn) } : undefined} onClose={toggleSourceTv} closed={!sourceOpen} rasterCursor={scopeOpen && scopeCursor && sourceDriver === driver ? driver.rasterPosition(scopeCursor.line, scopeCursor.u) : null} grip={dragHandle('videos')} />}
      {openScreens.map((program) => {
        const upstream = program.chain.map((id) => loaded?.lab.programs.find((each) => each.id === id)?.name ?? id)
        // Each screen on its board's standard (boards of several standards in one chain).
        const screenDriverName = program.videoDriver || driverName
        const screenDriver = videoDriverFor(screenDriverName)
        return <VideoPanel key={program.id} title={program.title} driver={screenDriver} driverName={screenDriverName}
          screen={{ id: program.id, chain: [...program.chain, program.id], output: program.output }} generated={generatedPath(loaded?.lab, program)} valid={snapshot?.boards[program.id]?.valid ?? false}
          firmware={`${firmwareEntry(program.folder)?.manifest.name ?? program.folder} · ${program.name} on ${program.board?.name ?? program.boardId}`}
          idleHint={`Run ${program.name}${upstream.length ? ` (fed by ${upstream.join(' → ')})` : ''} to show its ${program.output.toUpperCase()} output`}
          sourceUrl={sourceUrl} sourceLabel={sourceLabel} pixels={sourcePixels} sourceView={sourceView}
          view={panelViews[program.id] ?? DEFAULT_VIEW} onViewChange={(view) => setPanelViews((views) => ({ ...views, [program.id]: view }))}
          audio={sourceVideo || makesSoundPath(loaded?.lab, program) ? panelAudio(program.id) : undefined}
          run={{ running: Boolean(running[program.id]), onToggle: () => lab.toggle(program.id) }}
          onConnectRenderer={connectRenderer}
          onConnectEncoder={sourceEncoder.connect}
          mediaShape={mediaShape}
          // The only TV screen unloads the firmware (nothing left in the chain).
          onClose={() => lab.removeScreen(program.id)}
          closeTitle={screens.length > 1
            ? `Remove ${program.name} (${program.board?.name ?? program.boardId}) from the chain: the TV on its right is then fed by the one on its left (load the firmware again to restore it)`
            : `Unload ${program.name} (${program.board?.name ?? program.boardId}): no firmware is loaded then, also when the page opens again (load one from the Firmware Loader)`}
          rasterCursor={scopeOpen && scopeCursor && screenDriver === driver ? driver.screenPosition(scopeCursor.line, scopeCursor.u, (panelViews[program.id] ?? DEFAULT_VIEW).displayMode) : null}
          grip={dragHandle('videos')} headerProps={tvHandle(program.id)} dropProps={tvDropZone(program.id)}
          dropSide={tvDrop?.id === program.id && tvDrag !== program.id ? (tvDrop.after ? 'after' : 'before') : null} />
      })}
    </section>,

    firmware: firmwareOpen && <FirmwarePanel key="firmware" {...chrome('firmware', 'page-panel firmware-panel', () => setFirmwareOpen(false))} runtime={lab}
      expanded={firmwareExpanded} onExpandedChange={setFirmwareExpanded} />,

    emulator: emulatorOpen && <FirmwareEmulatorPanel key="emulator" {...chrome('emulator', 'page-panel firmware-emulator-panel', () => setEmulatorOpen(false))}
      lab={loaded?.lab ?? null} driver={driver} snapshot={snapshot} running={running} onToggle={lab.toggle} onReset={lab.reset}
      uiRate={uiRate} onUiRateChange={setUiRate} droppedFrames={lab.droppedFrames} onCpuStats={setCpuStats} />,

    scope: scopeOpen && isCompositeDriver(driver) && <ScopePanel key="scope" {...chrome('scope', 'page-panel scope-panel', () => { setScopeOpen(false); setScopeCursor(null) })}
      driver={driver} traces={traces} pixels={sourcePixels} signal={sourceSignal} foreign={foreign} onCursor={setScopeCursor} readAudio={readAudio} onShowAudio={setScopeAudio} />,
  }

  return <main>
    <header className="topbar"><div><button className="mark" aria-label="About" onClick={() => setOverlay('about')}><DancingLogo className="mark-logo" still label="Analog Video Lab logo" /></button><div><h1>Analog TV Video Lab</h1><p>CVBS Emulator · AVR Emulator · Oscilloscope · AV Processor</p></div></div>
      <div className="app-menu" ref={menuRef}>
        <button className="config-menu" aria-label="Menu" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>☰</button>
        {menuOpen && <div className="menu-popup" role="menu">
          <button role="menuitemcheckbox" aria-checked={firmwareOpen} onClick={menuAction(() => setFirmwareOpen((open) => !open))}><ChipIcon mark="load" className="menu-icon" />Firmware Loader</button>
          <button role="menuitemcheckbox" aria-checked={emulatorOpen} onClick={menuAction(() => setEmulatorOpen((open) => !open))}><ChipIcon mark="run" className="menu-icon" />MCU Emulator</button>
          <button role="menuitemcheckbox" aria-checked={scopeOpen} onClick={menuAction(() => setScopeOpen(!scopeOpen))}><ScopeIcon className="menu-icon" />Scope</button>
          <button role="menuitemcheckbox" aria-checked={soundOn} title="Play the source with sound (remembered in this browser)" onClick={menuAction(() => setSoundOn((on) => !on))}><SoundIcon className="menu-icon" />Sound</button>
          <button role="menuitemcheckbox" aria-checked={autoLoad} title="Show the last link used (else the first preset) when the page opens (remembered in this browser)" onClick={menuAction(() => setAutoLoad((on) => !on))}><TvIcon className="menu-icon" />Auto-load source</button>
          <button role="menuitemcheckbox" aria-checked={autoStart} title="Start the loaded firmware's emulators when the page opens (remembered in this browser)" onClick={menuAction(() => setAutoStart((on) => !on))}><RunIcon action="start" className="menu-icon" />Auto-start emulators</button>
          <button role="menuitemcheckbox" aria-checked={overlay === 'documentation'} onClick={menuAction(() => setOverlay((open) => open === 'documentation' ? null : 'documentation'))}><DocumentIcon className="menu-icon" />Documentation</button>
          <button role="menuitemcheckbox" aria-checked={overlay === 'about'} onClick={menuAction(() => setOverlay((open) => open === 'about' ? null : 'about'))}><InfoIcon className="menu-icon" />About</button>
          <button role="menuitem" className="menu-separated" title="Copy a link that opens the lab exactly as it is now (firmware, boards, TV order, panels, source, views, sound, layout)" onClick={menuAction(copyLink)}><LinkIcon className="menu-icon" />Copy link</button>
        </div>}
      </div>
    </header>

    {overlay === 'about' && <AboutPanel onClose={() => setOverlay(null)} />}
    {overlay === 'documentation' && <Suspense fallback={null}><DocumentationPanel onClose={() => setOverlay(null)} onAbout={() => setOverlay('about')} /></Suspense>}

    {/* Source TV button first (its Select source menu holds the presets, Url and File). A file can be dropped anywhere on the toolbar. */}
    <div className="toolbar" onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }} onDrop={(event) => {
      const file = event.dataTransfer.files[0]
      if (!file || convertingRef.current) return
      event.preventDefault()
      setSource(file)
    }}>
      <button className="tv-toggle" aria-pressed={sourceOpen} aria-label="Source TV" title={sourceOpen ? 'Hide the Source TV' : 'Show the Source TV'} onClick={toggleSourceTv}><TvIcon /></button>
      {screens.length > 0 && <div className="tv-toggles" role="group" aria-label="TV screens">
        {screens.map((program) => {
          const open = !closedTvs[program.id]
          return <button key={program.output} className="tv-toggle" aria-pressed={open}
            title={`${open ? 'Hide' : 'Show'} ${program.title} (${program.output.toUpperCase()})`} onClick={() => toggleTv(program)}>
            <TvIcon /><span>{program.title}</span>
          </button>
        })}
      </div>}
      <input ref={fileInputRef} type="file" hidden disabled={converting} accept="video/*,.avi,.mp4,.mkv,.mov" onChange={(e) => {
        // Converted, then played: the menu closes once it shows.
        if (e.target.files?.[0]) setSource(e.target.files[0])
        e.target.value = ''
      }} />
      {converting && <div className="transport"><span>Converting {Math.round(conversionProgress * 100)}%</span>
        <button className="cancel" onClick={() => { cancelledRef.current = true; cancelConversion() }}>Cancel</button></div>}
      {/* Any click or key press on the page lets the sound play (this button is only the hint where to click). */}
      {awaitingGesture && wantsSound && <button className="sound-hint" title="The browser holds the sound back until the page is clicked" onClick={() => setAwaitingGesture(false)}>
        <b aria-hidden="true">🔇</b><span>Click to enable sound</span></button>}
      {anyRunning
        ? <button className="run" onClick={lab.reset} title="Reset every emulator (firmware and EEPROM reload on the next start); pause each one with its TV's ⏸ button"><RunIcon action="reset" />Reset Emulation</button>
        : loaded
          // Loaded, nothing running (no auto-start): it glows too.
          ? <button className="run attention" onClick={() => lab.start()} title="Start every emulator of the loaded firmware"><RunIcon action="start" />Start Emulation</button>
          // Nothing to run yet: it glows until a firmware is loaded.
          : <button className="run attention" onClick={openFirmwareLoader} title="No firmware loaded: open the Firmware Loader (at the top of the page)"><RunIcon action="load" />Load Firmware</button>}
    </div>

    {shown.flatMap((id, index) => [dropSlotLine(index), sections[id]])}
    {dropSlotLine(shown.length)}
    {/* Remounted per new message: it slides up with a full time bar (the same message again restarts it). */}
    <StatusToast key={status.message} message={status.message} id={status.id} />
  </main>
}

export default App
