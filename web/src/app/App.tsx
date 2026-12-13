import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import './App.css'
import { DEFAULT_UI_RATE, uiRateFps, uiRateOf, type UiRate } from '../lab/uiRate'
import { foreignSource } from '../drivers/video/foreignSource'
import { DEFAULT_VIDEO_DRIVER, videoDriverFor } from '../drivers/video/videoDrivers'
import { isCompositeDriver } from '../drivers/video/videoDriver'
import { AVGA_CHANNELS, avgaChannelChain } from '../drivers/video/avga/avgaChannels'
import { chainTimelines, generatedPath, SOURCE } from '../lab/labConfig'
import { DEFAULT_FIRMWARE, firmwareEntry } from '../lab/manifests'
import { useLabRuntime } from '../lab/useLabRuntime'
import { NO_FIRMWARE, createFirmwareStore, storedChain } from '../lab/firmwareStore'
import { useJoystickKeys } from '../lab/useJoystickKeys'
import { useSourceEncoder } from '../lab/useSourceEncoder'
import { makesSoundPath, useLabAudio } from '../lab/useLabAudio'
import {
  LINK_CHAIN, LINK_CLOSED, LINK_FIRMWARE, LINK_FPS, LINK_MODE, LINK_OPEN, LINK_ORDER, LINK_REQUEST, LINK_VIEWS, linkShows,
  pageLink, type SectionId,
} from './pageLink'
import { FirmwareEmulatorPanel } from '../panels/FirmwareEmulatorPanel'
import { FirmwarePanel } from '../panels/FirmwarePanel'
import { ScopePanel, type ScopeCursor, type ScopeTrace } from '../panels/ScopePanel'
import { AboutPanel, DancingLogo } from '../panels/AboutPanel'
import { StatusToast } from '../panels/StatusToast'
import { ChipIcon, DocumentIcon, InfoIcon, LinkIcon, RunIcon, ScopeIcon, SoundIcon, TvIcon } from '../panels/icons'
import { VideoPanel, type MediaShape, type PanelView } from '../panels/VideoPanel'
import { sourceSignalOf, type SourceView } from '../panels/sourceView'
import { AppMenu, type MenuItem } from './AppMenu'
import { SourceControls } from './SourceControls'
import { useStoredFlag } from './storage'
import { useAudible } from './useAudible'
import { useSectionDrag } from './useSectionDrag'
import { useSourceMedia } from './useSourceMedia'
import { useTvDrag } from './useTvDrag'

/**
 * The page: the toolbar, the ☰ menu, the video row (Source TV and one TV screen per program) and the movable panels.
 * The parts with their own state live in hooks next to it: the source media (`useSourceMedia`), the panels heard
 * (`useAudible`), dragging sections and TV screens (`useSectionDrag`, `useTvDrag`), the stored settings (`storage`);
 * the loaded firmware and its emulators are `lab/useLabRuntime`.
 */

/** The documentation (Markdown and pictures) loads only when opened. */
const DocumentationPanel = lazy(() => import('../panels/DocumentationPanel').then((module) => ({ default: module.DocumentationPanel })))

/** Scope trace colours of the TV screens, in screen order (the source trace is white). */
const TRACE_COLORS = ['#50e3c2', '#ff8c42', '#c792ea', '#ffd166', '#7aa2f7']
const DEFAULT_VIEW: PanelView = { displayMode: 'tv', colorMode: 'color', decoding: 'model' }
/** tv1..tvN -> 1..N, for screen order. */
const tvNumber = (output: string) => Number(output.slice(2)) || 0

/** The firmware chosen last, remembered in this browser (a page opened from a link leaves the memory alone). */
const firmwareStore = createFirmwareStore(!LINK_MODE)

function App() {
  /** The last status message; `id` counts them, so the same message again shows the toast again. */
  const [status, setStatusEntry] = useState({ message: 'Loading firmware…', id: 0 })
  const setStatus = useCallback((message: string) => setStatusEntry((last) => ({ message, id: last.id + 1 })), [])
  const [emulatorOpen, setEmulatorOpen] = useState(linkShows('emulator'))
  const [firmwareOpen, setFirmwareOpen] = useState(linkShows('firmware'))
  /** The Firmware Loader's body (menu and details) is shown. */
  const [firmwareExpanded, setFirmwareExpanded] = useState(false)
  /** Frame point under the scope cursor while hovering (cross on the original picture). */
  const [scopeCursor, setScopeCursor] = useState<ScopeCursor | null>(null)
  /** View of each TV screen, by program id. */
  const [panelViews, setPanelViews] = useState<Record<string, PanelView>>(LINK_VIEWS)
  const [scopeOpen, setScopeOpen] = useStoredFlag('analog-video-lab:scope', linkShows('scope'))
  /** Full-height panel over the page, opened from the ☰ menu (one at a time). */
  const [overlay, setOverlay] = useState<'about' | 'documentation' | null>(
    LINK_OPEN?.has('about') ? 'about' : LINK_OPEN?.has('documentation') ? 'documentation' : null)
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
  /** The latest source frame, kept for a new firmware worker (`useSourceMedia` samples it). */
  const sourcePixelsRef = useRef<Uint8ClampedArray | null>(null)
  /** ☰ Sound: play the source with sound (remembered across reloads); the player's mute button sets it too. */
  const [soundOn, setSoundOn] = useStoredFlag('analog-video-lab:sound')
  /** ☰ Auto-load source: show the first preset when the page opens. */
  const [autoLoad, setAutoLoad] = useStoredFlag('analog-video-lab:auto-load')
  /** ☰ Auto-start emulators: start the loaded firmware's emulators when the page opens. */
  const [autoStart, setAutoStart] = useStoredFlag('analog-video-lab:auto-start')
  /** The MCU emulator panel shows CPU stats (the boards' CPU state is only taken then). */
  const [cpuStats, setCpuStats] = useState(false)
  /** How the source's composite is made (the Source TV's signal toggles; this session only). */
  const [sourceView, setSourceView] = useState<SourceView>({ encoder: null, colorMode: 'color' })
  /** The shape of the media loaded last (4:3 or 16:9, found by the Source TV): every screen takes it. */
  const [mediaShape, setMediaShape] = useState<MediaShape>({ aspect: '4:3' })
  const sourceSignal = sourceSignalOf(sourceView)
  /** The standard encoder's composite of the source, made once per frame for the boards and every screen. */
  const sourceEncoder = useSourceEncoder()

  /** The loaded firmware and its emulators (one AVR board per program). */
  const lab = useLabRuntime({ setStatus, uiRate, cpuStats: emulatorOpen && cpuStats, sourcePixelsRef, sourceSignal, connectEncoder: sourceEncoder.connect, store: firmwareStore })
  const { loaded, snapshot, running } = lab
  // The loaded firmware's buttons, played from the keyboard (firmware.json keymap).
  useJoystickKeys(loaded?.lab ?? null, lab.setControls)
  /** The boards' standard: the loaded firmware's; without one, the Source TV encoder's (else the default). The TV
   *  screens, the scope and the UI refresh rate use it. */
  const driverName = loaded?.lab.videoDriver ?? sourceView.encoder ?? DEFAULT_VIDEO_DRIVER
  const driver = videoDriverFor(driverName)
  /** The scope's standard: the lab's, or the composite view of a standard without one (AVGA's PAL-compatible output). */
  const scopeDriver = isCompositeDriver(driver) ? driver : driver.compositeView
  /** The source's standard: the Source TV encoder's (chosen on its own; the boards get its signal whatever their
   *  standard), else the boards' (signal model). The source is sampled on its raster. */
  const sourceDriverName = sourceView.encoder ?? driverName
  const sourceDriver = videoDriverFor(sourceDriverName)
  const uiFps = uiRateFps(uiRate, driver)
  const anyRunning = Object.values(running).some(Boolean)
  /** TV screens: one per program, in screen order (tv1, tv2, ...). */
  const screens = useMemo(() => [...(loaded?.lab.programs ?? [])].sort((a, b) => tvNumber(a.output) - tvNumber(b.output)), [loaded?.lab])
  const connectRendererRef = useRef(lab.connectRenderer)
  useEffect(() => { connectRendererRef.current = lab.connectRenderer })
  const connectRenderer = useCallback((screen: string, port: MessagePort) => connectRendererRef.current(screen, port), [])
  /** A program's video input is the source (its chain starts there): the boards need the source's frames, and an
   *  audio firmware its sound. */
  const sourceUsed = useMemo(() => loaded?.lab.programs.some((program) => program.manifest.input === SOURCE) ?? false, [loaded?.lab])
  /** The Source TV is loaded (its player plays and is sampled): shown, or needed by the firmware. Otherwise it is
   *  unloaded to save resources (also when the page opens with it hidden); its TV button loads it again. */
  const sourceActive = sourceOpen || sourceUsed

  const source = useSourceMedia({ setStatus, sourceDriver, sourceActive, sourcePixelsRef, postSource: lab.postSource, uiFps, soundOn, setSoundOn, autoLoad })
  const { sourceUrl, sourceLabel, sourceVideo, sourcePixels } = source
  useEffect(() => {
    // Right after a standard change the frame may still be on the previous raster: the encoder waits for the next one.
    if (sourceSignal === 'model' || (sourcePixels && sourcePixels.length !== sourceDriver.rasterWidth * sourceDriver.rasterHeight * 4)) return
    sourceEncoder.encode(sourceDriverName, sourcePixels, sourceSignal)
  }, [sourceEncoder, sourceDriverName, sourceDriver, sourcePixels, sourceSignal])
  /** A source made by another standard than the boards': the scope plots it on their time axis. */
  const foreign = useMemo(() => sourceSignal !== 'model' && sourceDriver !== driver && isCompositeDriver(sourceDriver) && isCompositeDriver(driver)
    ? foreignSource(sourceDriver, driver) : undefined, [sourceSignal, sourceDriver, driver])

  const sound = useAudible({ lab: loaded?.lab, screens, running, sourceVideo, soundOn, setSoundOn })
  const { withAudio, panelAudio } = sound
  /** The scope shows audio traces (keeps the audio chains running even when muted). */
  const [scopeAudio, setScopeAudio] = useState(false)
  const { readAudio } = useLabAudio({ video: sourceVideo, lab: loaded?.lab, snapshot, driver, audible: sound.audible, sound: soundOn, scopeAudio: scopeOpen && scopeAudio })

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
    const stored = firmwareStore.read()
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

  const sections = useSectionDrag({ videos: true, firmware: firmwareOpen, emulator: emulatorOpen, scope: scopeOpen })
  const { dragHandle, chrome } = sections
  const tvDrag = useTvDrag(screens.map((program) => program.id), lab.reorderScreens)

  /** ☰ Copy link: the current set-up as a page link (see pageLink.ts), to the clipboard. */
  const copyLink = () => {
    // An unloaded Source TV (closed, no firmware takes the source) plays nothing: the link names no source and does
    // not make it the heard panel.
    const heardPanel = [...withAudio].find((panel) => (sourceActive || panel !== SOURCE) && sound.heard(panel))
    const url = pageLink({
      links: loaded?.links ?? [],
      order: loaded?.order ?? null,
      open: [firmwareOpen && 'firmware', emulatorOpen && 'emulator', scopeOpen && 'scope', sourceOpen && 'source'].filter((name): name is string => Boolean(name)),
      closed: screens.filter((program) => closedTvs[program.id]).map((program) => program.id),
      source: sourceActive ? sourceUrl : '',
      views: Object.fromEntries(screens.flatMap((program) => panelViews[program.id] ? [[program.id, panelViews[program.id]]] : [])),
      audio: withAudio.size ? heardPanel ?? 'none' : null,
      layout: sections.sectionOrder,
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
    sections.setSectionOrder((order) => ['firmware', ...order.filter((id) => id !== 'firmware')])
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const toggleTv = (program: { id: string }) =>
    setClosedTvs((closed) => ({ ...closed, [program.id]: !closed[program.id] }))
  const openScreens = screens.filter((program) => !closedTvs[program.id])

  /** Scope traces: the source (only while the Source TV is loaded: unloaded, there is no source signal), then the
   *  signal of every TV screen (the mux chain from the source to it); none while the scope is closed. */
  const traces = useMemo((): ScopeTrace[] => scopeOpen ? [
    ...(sourceActive ? [{ id: SOURCE, label: 'Source TV', color: '#dce7e4', chain: [], valid: true, audio: sourceVideo !== null }] : []),
    ...screens.flatMap((program, index) => {
      const chain = chainTimelines(snapshot, program, driverName)
      const valid = snapshot?.boards[program.id]?.valid ?? false
      const levels = scopeDriver?.composite.levels
      // An AVGA program also has its RGB and sync channels (switched on in the scope's menu).
      const channels = levels ? AVGA_CHANNELS.flatMap((channel) => {
        const channelChain = avgaChannelChain(chain, channel.id, levels)
        return channelChain ? [{ id: `${program.id}:${channel.id}`, label: `${program.title} ${channel.label}`, color: channel.color, chain: channelChain, valid, optional: true }] : []
      }) : []
      return [{
        id: program.id,
        label: program.title,
        color: TRACE_COLORS[index % TRACE_COLORS.length],
        chain,
        valid,
        audio: (sourceVideo !== null || makesSoundPath(loaded?.lab, program)) && withAudio.has(program.id),
      }, ...channels]
    }),
  ] : [], [scopeOpen, sourceActive, screens, snapshot, sourceVideo, withAudio, loaded?.lab, driverName, scopeDriver])

  const menuItems: MenuItem[] = [
    { label: 'Firmware Loader', icon: <ChipIcon mark="load" className="menu-icon" />, checked: firmwareOpen, onSelect: () => setFirmwareOpen((open) => !open) },
    { label: 'MCU Emulator', icon: <ChipIcon mark="run" className="menu-icon" />, checked: emulatorOpen, onSelect: () => setEmulatorOpen((open) => !open) },
    { label: 'Scope', icon: <ScopeIcon className="menu-icon" />, checked: scopeOpen, onSelect: () => setScopeOpen(!scopeOpen) },
    { label: 'Sound', icon: <SoundIcon className="menu-icon" />, checked: soundOn, title: 'Play the source with sound (remembered in this browser)', onSelect: () => setSoundOn((on) => !on) },
    { label: 'Auto-load source', icon: <TvIcon className="menu-icon" />, checked: autoLoad, title: 'Show the last link used (else the first preset) when the page opens (remembered in this browser)', onSelect: () => setAutoLoad((on) => !on) },
    { label: 'Auto-start emulators', icon: <RunIcon action="start" className="menu-icon" />, checked: autoStart, title: "Start the loaded firmware's emulators when the page opens (remembered in this browser)", onSelect: () => setAutoStart((on) => !on) },
    { label: 'Documentation', icon: <DocumentIcon className="menu-icon" />, checked: overlay === 'documentation', onSelect: () => setOverlay((open) => open === 'documentation' ? null : 'documentation') },
    { label: 'About', icon: <InfoIcon className="menu-icon" />, checked: overlay === 'about', onSelect: () => setOverlay((open) => open === 'about' ? null : 'about') },
    { label: 'Copy link', icon: <LinkIcon className="menu-icon" />, separated: true, title: 'Copy a link that opens the lab exactly as it is now (firmware, boards, TV order, panels, source, views, sound, layout)', onSelect: copyLink },
  ]

  const panels: Record<SectionId, ReactNode> = {
    videos: <section key="videos" ref={panelsRef} {...sections.dropZone('videos', 'panels')} style={{ '--columns': Math.max(1, Math.min(3, (sourceOpen ? 1 : 0) + openScreens.length)) } as CSSProperties}>
      {/* A playing source always has a sound button: its panel's (audio firmware) or else the player's (☰ Sound).
          Hidden and not needed, it is not on the page at all (no player): see `sourceActive`. */}
      {sourceActive && <VideoPanel title="Source TV" driver={sourceDriver} driverName={sourceDriverName} onSourceVideo={source.setSourceVideo} sourceUrl={sourceUrl} sourceLabel={sourceLabel} pixels={sourcePixels} sourceView={sourceView} onSourceViewChange={setSourceView} mediaShape={mediaShape} onMediaShape={setMediaShape} onConnectEncoder={sourceEncoder.connect}
        sourceMenu={{ open: source.menuOpen, onToggle: () => source.setMenuOpen((open) => !open), content: <SourceControls source={source} />, attention: !source.sourceLive, failed: source.sourceFailed }} audio={sourceVideo ? panelAudio(SOURCE) ?? { on: soundOn, onToggle: () => setSoundOn(!soundOn) } : undefined} onClose={toggleSourceTv} closed={!sourceOpen} rasterCursor={scopeOpen && scopeCursor && sourceDriver === driver ? driver.rasterPosition(scopeCursor.line, scopeCursor.u) : null} grip={dragHandle('videos')} />}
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
          grip={dragHandle('videos')} headerProps={tvDrag.tvHandle(program.id)} dropProps={tvDrag.tvDropZone(program.id)}
          dropSide={tvDrag.dropSide(program.id)} />
      })}
    </section>,

    firmware: firmwareOpen && <FirmwarePanel key="firmware" {...chrome('firmware', 'page-panel firmware-panel', () => setFirmwareOpen(false))} runtime={lab}
      expanded={firmwareExpanded} onExpandedChange={setFirmwareExpanded} />,

    emulator: emulatorOpen && <FirmwareEmulatorPanel key="emulator" {...chrome('emulator', 'page-panel firmware-emulator-panel', () => setEmulatorOpen(false))}
      lab={loaded?.lab ?? null} driver={driver} snapshot={snapshot} running={running} onToggle={lab.toggle} onReset={lab.reset}
      uiRate={uiRate} onUiRateChange={setUiRate} droppedFrames={lab.droppedFrames} onCpuStats={setCpuStats} />,

    scope: scopeOpen && scopeDriver && <ScopePanel key="scope" {...chrome('scope', 'page-panel scope-panel', () => { setScopeOpen(false); setScopeCursor(null) })}
      driver={scopeDriver} traces={traces} pixels={sourcePixels} signal={sourceSignal} foreign={foreign} onCursor={setScopeCursor} readAudio={readAudio} onShowAudio={setScopeAudio} />,
  }
  /** The gap before shown section `slot`: a line shows where the dragged section can go. */
  const dropSlotLine = (slot: number) => <div key={`slot-${slot}`} aria-hidden="true" {...sections.dropSlotProps(slot)} />

  return <main>
    <header className="topbar"><div><button className="mark" aria-label="About" onClick={() => setOverlay('about')}><DancingLogo className="mark-logo" still label="Analog Video Lab logo" /></button><div><h1>Analog TV Video Lab</h1><p>CVBS Emulator · AVR Emulator · Oscilloscope · AV Processor</p></div></div>
      <AppMenu items={menuItems} />
    </header>

    {overlay === 'about' && <AboutPanel onClose={() => setOverlay(null)} />}
    {overlay === 'documentation' && <Suspense fallback={null}><DocumentationPanel onClose={() => setOverlay(null)} onAbout={() => setOverlay('about')} /></Suspense>}

    {/* Source TV button first (its Select source menu holds the presets, Url and File). A file can be dropped anywhere on the toolbar. */}
    <div className="toolbar" onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }} onDrop={(event) => {
      const file = event.dataTransfer.files[0]
      if (!file || source.isConverting()) return
      event.preventDefault()
      void source.openFile(file)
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
      <input ref={source.fileInputRef} type="file" hidden disabled={source.converting} accept="video/*,.avi,.mp4,.mkv,.mov" onChange={(e) => {
        // Converted, then played: the menu closes once it shows.
        if (e.target.files?.[0]) void source.openFile(e.target.files[0])
        e.target.value = ''
      }} />
      {source.converting && <div className="transport"><span>Converting {Math.round(source.conversionProgress * 100)}%</span>
        <button className="cancel" onClick={source.cancelOpenFile}>Cancel</button></div>}
      {/* Any click or key press on the page lets the sound play (this button is only the hint where to click). */}
      {sound.awaitingGesture && sound.wantsSound && <button className="sound-hint" title="The browser holds the sound back until the page is clicked" onClick={sound.dismissGesture}>
        <b aria-hidden="true">🔇</b><span>Click to enable sound</span></button>}
      {anyRunning
        ? <button className="run" onClick={lab.reset} title="Reset every emulator (firmware and EEPROM reload on the next start); pause each one with its TV's ⏸ button"><RunIcon action="reset" />Reset Emulation</button>
        : loaded
          // Loaded, nothing running (no auto-start): it glows too.
          ? <button className="run attention" onClick={() => lab.start()} title="Start every emulator of the loaded firmware"><RunIcon action="start" />Start Emulation</button>
          // Nothing to run yet: it glows until a firmware is loaded.
          : <button className="run attention" onClick={openFirmwareLoader} title="No firmware loaded: open the Firmware Loader (at the top of the page)"><RunIcon action="load" />Load Firmware</button>}
    </div>

    {sections.shown.flatMap((id, index) => [dropSlotLine(index), panels[id]])}
    {dropSlotLine(sections.shown.length)}
    {/* Remounted per new message: it slides up with a full time bar (the same message again restarts it). */}
    <StatusToast key={status.message} message={status.message} id={status.id} />
  </main>
}

export default App
