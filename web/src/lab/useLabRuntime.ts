import { useEffect, useRef, useState } from 'react'
import { erasedEeprom } from '../avr-emulator/avrBoard'
import { parseEepromHex } from '../avr-emulator/ihex'
import type { LabSnapshot, RunState } from '../avr-emulator/labRuntime'
import type { LabReply, LabRequest } from '../avr-emulator/labWorker'
import type { SourceSignal } from '../video-driver/videoDriver'
import { videoDriverFor } from '../video-driver/videoDrivers'
import { uiRateFps, type UiRate } from '../uiRate'
import { firmwareEntry, readFirmwareFile } from './manifests'
import { arrangeChain, chainEntry, orderWithLastLink, resolveLab, runtimePrograms, tvNumber, type BoardOverrides, type ChainLink, type LabConfig, type LabProgram } from './labConfig'
import type { ConnectEncoder } from './useSourceEncoder'
import { LINK_MODE } from '../pageLink'

/**
 * The loaded firmware and its emulators, for the UI: loads a firmware folder (its flash and EEPROM images, from the
 * paths in its firmware.json) on the chosen boards, and drives the firmware worker (labWorker.ts) that runs one
 * board worker per program. The UI only sees program ids, names and snapshots.
 */

/** A firmware as loaded: resolved programs, the flash image of each and where it came from, edited EEPROMs. */
export type LoadedFirmware = {
  lab: LabConfig
  /** The firmware folders, the first loaded and the ones chained after it, with their board choices. */
  links: ChainLink[]
  /** The programs in the chain after dragging TV screens or closing them with their × (program ids, in screen order;
   *  one linear chain), or null: as the firmware wires them. */
  order: string[] | null
  hex: Record<string, string>
  /** Origin of each flash image (firmware.json file or an uploaded file). */
  hexSource: Record<string, string>
  eeprom: Record<string, Uint8Array<ArrayBuffer>>
}

/** The firmware chosen last (and the firmware chained after it, and its TV screens as moved or closed), remembered in
 *  this browser; `NO_FIRMWARE` once its last TV screen unloaded it (the page then opens without firmware). */
const STORAGE_KEY = 'analog-video-lab:firmware'
export type StoredFirmware = { folder: string; boards: BoardOverrides; chain: ChainLink[]; order: string[] | null }
export const NO_FIRMWARE = 'none'

export function storedFirmware(): StoredFirmware | typeof NO_FIRMWARE | null {
  if (LINK_MODE) return null
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<StoredFirmware> | null
    if (value?.folder === NO_FIRMWARE) return NO_FIRMWARE
    if (!value || typeof value.folder !== 'string') return null
    const chain = Array.isArray(value.chain) ? value.chain.filter((link) => typeof link?.folder === 'string').map((link) => ({ folder: link.folder, boards: link.boards ?? {} })) : []
    const order = Array.isArray(value.order) && value.order.every((id) => typeof id === 'string') ? value.order : null
    return { folder: value.folder, boards: value.boards ?? {}, chain, order }
  } catch {
    return null
  }
}

/** The stored firmware as a chain: the folder first, then the chained ones. */
export const storedChain = (stored: StoredFirmware): ChainLink[] => [{ folder: stored.folder, boards: stored.boards }, ...stored.chain]

function storeFirmware(value: StoredFirmware | typeof NO_FIRMWARE) {
  // A page opened from a link leaves this browser's memory alone.
  if (LINK_MODE) return
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value === NO_FIRMWARE ? { folder: NO_FIRMWARE } : value)) } catch { /* storage unavailable */ }
}

/** Remember a chain of firmware folders and its TV order. */
const storeChain = (links: readonly ChainLink[], order: string[] | null) =>
  storeFirmware({ folder: links[0].folder, boards: links[0].boards, chain: links.slice(1), order })

/** EEPROM image text -> bytes of an EEPROM of `size` (missing bytes stay erased). */
export function eepromFromHex(text: string, size: number): Uint8Array<ArrayBuffer> {
  const bytes = erasedEeprom(size)
  bytes.set(parseEepromHex(text, size))
  return bytes
}

/** The firmware worker's subscription to the page's source encoder. */
const ENCODER_SUBSCRIBER = 'firmware'

export function useLabRuntime({ setStatus, uiRate, cpuStats, sourcePixelsRef, sourceSignal, connectEncoder }: {
  setStatus: (message: string) => void
  /** UI refresh rate (snapshots), on the loaded firmware's standard. */
  uiRate: UiRate
  /** The CPU stats view is open: snapshots carry the boards' CPU state (otherwise it is not taken). */
  cpuStats: boolean
  /** Latest source frame, handed to a new firmware worker. */
  sourcePixelsRef: { readonly current: Uint8ClampedArray | null }
  /** How the source's composite is made for the boards (the Source TV's signal toggles). */
  sourceSignal: SourceSignal
  /** Subscribes the firmware worker to the page's source encoder (the boards' encoded source). */
  connectEncoder: ConnectEncoder
}) {
  const [loaded, setLoadedState] = useState<LoadedFirmware | null>(null)
  const uiFps = uiRateFps(uiRate, videoDriverFor(loaded?.lab.videoDriver))
  /** Mirror of `loaded` for actions that run right after a load (before React re-renders). */
  const loadedRef = useRef<LoadedFirmware | null>(null)
  const [loading, setLoading] = useState(false)
  /** EEPROM held by the running boards (null while no worker runs). */
  const [runningEeprom, setRunningEeprom] = useState<Record<string, Uint8Array> | null>(null)
  const [snapshot, setSnapshot] = useState<LabSnapshot | null>(null)
  const [running, setRunning] = useState<RunState>({})
  const [droppedFrames, setDroppedFrames] = useState(0)
  const workerRef = useRef<Worker | null>(null)
  const uiFpsRef = useRef(uiFps)
  const cpuStatsRef = useRef(cpuStats)
  const sourceSignalRef = useRef(sourceSignal)

  const setLoaded = (update: (current: LoadedFirmware | null) => LoadedFirmware | null) => {
    loadedRef.current = update(loadedRef.current)
    setLoadedState(loadedRef.current)
  }
  const post = (message: LabRequest, transfer: Transferable[] = []) => workerRef.current?.postMessage(message, transfer)
  const programName = (id: string) => loadedRef.current?.lab.programs.find((program) => program.id === id)?.name ?? id

  const stopWorker = () => {
    workerRef.current?.postMessage({ type: 'reset' } satisfies LabRequest)
    workerRef.current?.terminate()
    workerRef.current = null
    connectEncoder(ENCODER_SUBSCRIBER, null)
    setRunning({})
    setSnapshot(null)
    setRunningEeprom(null)
  }

  const ensureWorker = (): Worker | null => {
    if (workerRef.current) return workerRef.current
    const current = loadedRef.current
    if (!current) {
      setStatus('No firmware loaded')
      return null
    }
    const worker = new Worker(new URL('../avr-emulator/labWorker.ts', import.meta.url), { type: 'module' })
    workerRef.current = worker
    worker.onerror = (event) => {
      if (workerRef.current !== worker) return
      stopWorker()
      setStatus(`Firmware worker error: ${event.message || 'unknown worker failure'}`)
    }
    worker.onmessage = ({ data: message }: MessageEvent<LabReply>) => {
      if (workerRef.current !== worker) return
      if (message.type === 'error') {
        stopWorker()
        setStatus(`Firmware worker error: ${message.message}`)
        return
      }
      setSnapshot(message.snapshot)
      setDroppedFrames(message.droppedFrames)
      setRunning(message.running)
      // Ask for the next snapshot only after this one has been rendered (two frames: commit, then canvas draws),
      // so snapshots never queue up faster than the UI can draw them.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (workerRef.current === worker) worker.postMessage({ type: 'ack' } satisfies LabRequest)
      }))
    }
    post({ type: 'configure', driver: current.lab.videoDriver, programs: runtimePrograms(current.lab, current.hex, current.eeprom) })
    setRunningEeprom({ ...current.eeprom })
    post({ type: 'fps', fps: uiFpsRef.current })
    post({ type: 'details', status: cpuStatsRef.current })
    postSource(sourcePixelsRef.current)
    const encoderChannel = new MessageChannel()
    post({ type: 'encoder', port: encoderChannel.port1 }, [encoderChannel.port1])
    connectEncoder(ENCODER_SUBSCRIBER, encoderChannel.port2)
    return worker
  }

  const describe = (id?: string) => id ? programName(id)
    : `Emulators (${loadedRef.current?.lab.programs.map((program) => program.name).join(' + ') ?? ''})`
  const idsOf = (id?: string) => id ? [id] : loadedRef.current?.lab.programs.map((program) => program.id) ?? []

  /** Start one program, or all when `id` is omitted. */
  const start = (id?: string) => {
    if (!ensureWorker()) return
    post({ type: 'start', id })
    setRunning((state) => ({ ...state, ...Object.fromEntries(idsOf(id).map((each) => [each, true])) }))
    setStatus(`${describe(id)} running`)
  }

  /** Pause one program, or all when `id` is omitted. A paused board keeps its state. */
  const pause = (id?: string) => {
    post({ type: 'stop', id })
    setRunning((state) => ({ ...state, ...Object.fromEntries(idsOf(id).map((each) => [each, false])) }))
    setStatus(`${describe(id)} paused · state kept`)
  }

  const toggle = (id?: string) => (idsOf(id).some((each) => running[each]) ? pause(id) : start(id))

  /** Stop every board and discard its state; the next start reloads flash and EEPROM. */
  const reset = () => {
    stopWorker()
    setStatus('Emulators reset · firmware and EEPROM reload on the next start')
  }

  /** Load a firmware folder on the given boards (flash and EEPROM from its firmware.json); `start` runs it;
   *  `remember` = false leaves the last firmware stored in this browser as it was (a page link's firmware). */
  const loadFirmware = (folder: string, overrides: BoardOverrides = {}, startAfter = false, remember = true): Promise<boolean> =>
    loadChain([{ folder, boards: overrides }], startAfter, remember)

  /** The chain of `links` (arranged by `order` if any) resolved and checked, or why it cannot run. */
  const resolveLinks = (links: readonly ChainLink[], order: string[] | null): LabConfig | string => {
    const chained = chainEntry(links)
    if ('error' in chained) return chained.error
    const lab = resolveLab(arrangeChain(chained.entry, order), chained.overrides)
    if (lab.programs.length === 0) return `${lab.entry.manifest.name}: none of its programs is in the TV order`
    if (lab.errors === 0) return lab
    const first = [...lab.issues, ...lab.programs.flatMap((program) => program.issues)].find((each) => each.severity === 'error')
    return `${lab.entry.manifest.name} cannot run: ${first?.message ?? `${lab.errors} errors`} (see the Firmware Loader panel)`
  }

  /** Flash and EEPROM images of `programs` from their firmware.json. */
  const readImages = async (programs: readonly LabProgram[]) => {
    const images = await Promise.all(programs.map(async (program) => {
      const { hex, eeprom } = program.manifest
      const size = program.mcu?.eepromBytes ?? 64
      return {
        id: program.id,
        hex: await readFirmwareFile(program.folder, hex),
        eeprom: eeprom ? eepromFromHex(await readFirmwareFile(program.folder, eeprom), size) : erasedEeprom(size),
      }
    }))
    return {
      hex: Object.fromEntries(images.map((image) => [image.id, image.hex])),
      hexSource: Object.fromEntries(programs.map((program) => [program.id, program.manifest.hex])),
      eeprom: Object.fromEntries(images.map((image) => [image.id, image.eeprom])),
    }
  }

  /**
   * The loaded firmware in another chain (reordered, programs removed or chained): only the boards' inputs and
   * outputs change. Running emulators are not reset: the boards kept run on with their state, new ones start
   * (running if the others run), removed ones stop.
   */
  const rewire = (next: LoadedFirmware) => {
    setLoaded(() => next)
    if (!workerRef.current) return
    post({ type: 'rewire', programs: runtimePrograms(next.lab, next.hex, next.eeprom) })
    const ids = next.lab.programs.map((program) => program.id)
    setRunning((state) => {
      const any = Object.values(state).some(Boolean)
      return Object.fromEntries(ids.map((id) => [id, state[id] ?? any]))
    })
    setRunningEeprom((state) => state && Object.fromEntries(ids.map((id) => [id, state[id] ?? next.eeprom[id]])))
  }
  /** The chain from the source, in screen order. */
  const chainText = (lab: LabConfig) => `source → ${[...lab.programs].sort((a, b) => tvNumber(a.output) - tvNumber(b.output)).map((program) => program.title).join(' → ')}`

  /** Chain a firmware after the loaded one(s): its source input is fed by the last TV screen of the chain. Its
   *  images are read; the emulators already loaded keep theirs (uploaded or edited ones too) and run on. With none
   *  loaded it starts the chain: loaded as it is, fed by the Source TV. */
  const chainFirmware = async (folder: string, boards: BoardOverrides = {}): Promise<boolean> => {
    const current = loadedRef.current
    if (!current) return loadFirmware(folder, boards)
    const links = [...current.links, { folder, boards }]
    const order = orderWithLastLink(current.order, links)
    const lab = resolveLinks(links, order)
    if (typeof lab === 'string') {
      setStatus(lab)
      return false
    }
    setLoading(true)
    try {
      const images = await readImages(lab.programs.filter((program) => !(program.id in current.hex)))
      rewire({
        ...current,
        lab,
        links,
        order,
        hex: { ...current.hex, ...images.hex },
        hexSource: { ...current.hexSource, ...images.hexSource },
        eeprom: { ...current.eeprom, ...images.eeprom },
      })
      storeChain(links, order)
      setStatus(`${firmwareEntry(folder)?.manifest.name ?? folder} chained: ${chainText(lab)}`)
      return true
    } catch (error) {
      setStatus(`Cannot chain ${folder}: ${error instanceof Error ? error.message : String(error)}`)
      return false
    } finally {
      setLoading(false)
    }
  }

  /** The loaded chain arranged by a new `order` (see `rewire`). */
  const rearrange = (order: string[], done: (lab: LabConfig) => string) => {
    const current = loadedRef.current
    if (!current) return
    const lab = resolveLinks(current.links, order)
    if (typeof lab === 'string') {
      setStatus(lab)
      return
    }
    rewire({ ...current, lab, order })
    storeChain(current.links, order)
    setStatus(done(lab))
  }

  /** TV screens in a new order (program ids): one linear chain, each fed by the screen on its left. */
  const reorderScreens = (order: string[]) => rearrange(order, (lab) => `TV screens reordered: ${chainText(lab)}`)

  /** Take a program (its TV screen, emulator and board) out of the chain; the others form one linear chain in their
   *  screen order. The last one unloads the firmware (no emulator, no TV screen). */
  const removeScreen = (id: string) => {
    const current = loadedRef.current
    const program = current?.lab.programs.find((each) => each.id === id)
    if (!current || !program) return
    if (current.lab.programs.length <= 1) {
      stopWorker()
      setLoaded(() => null)
      storeFirmware(NO_FIRMWARE)
      setStatus(`${program.name} (${program.board?.name ?? program.boardId}) unloaded: no firmware loaded (also when the page opens again) · load one from the Firmware Loader`)
      return
    }
    const screens = [...current.lab.programs].sort((a, b) => tvNumber(a.output) - tvNumber(b.output))
    rearrange(screens.map((each) => each.id).filter((each) => each !== id),
      (lab) => `${program.name} (${program.board?.name ?? program.boardId}) removed from the chain: ${chainText(lab)} · load the firmware again to restore it`)
  }

  /** Load firmware folders chained one after the other (one folder: that firmware), arranged by `order` if any: new
   *  emulators (the running ones are reset). */
  const loadChain = async (links: ChainLink[], startAfter = false, remember = true, order: string[] | null = null): Promise<boolean> => {
    const lab = resolveLinks(links, order)
    if (typeof lab === 'string') {
      setStatus(lab)
      return false
    }
    const name = lab.entry.manifest.name
    setLoading(true)
    try {
      const images = await readImages(lab.programs)
      stopWorker()
      setLoaded(() => ({ lab, links, order, ...images }))
      if (remember) storeChain(links, order)
      const boards = [...new Set(lab.programs.map((program) => program.board?.name ?? program.boardId))].join(', ')
      setStatus(`${name} loaded on ${boards}${lab.warnings ? ` · ${lab.warnings} warning${lab.warnings > 1 ? 's' : ''}` : ''}`)
      if (startAfter) start()
      return true
    } catch (error) {
      setStatus(`Cannot load ${name}: ${error instanceof Error ? error.message : String(error)}`)
      return false
    } finally {
      setLoading(false)
    }
  }

  /** New flash image for one program; a running board is reprogrammed and reset (its EEPROM is kept). */
  const setProgramHex = (id: string, text: string, source: string) => {
    setLoaded((current) => current && { ...current, hex: { ...current.hex, [id]: text }, hexSource: { ...current.hexSource, [id]: source } })
    if (workerRef.current) {
      post({ type: 'firmware', id, hex: text })
      setStatus(`${source} loaded · running ${programName(id)} reprogrammed and reset`)
    } else {
      setStatus(`${source} selected for ${programName(id)}`)
    }
  }

  /** The program's flash image from its firmware.json again. */
  const reloadProgramHex = async (id: string) => {
    const current = loadedRef.current
    const program = current?.lab.programs.find((each) => each.id === id)
    if (!current || !program) return
    try {
      setProgramHex(id, await readFirmwareFile(program.folder, program.manifest.hex), program.manifest.hex)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    }
  }

  const setProgramEeprom = (id: string, bytes: Uint8Array<ArrayBuffer>) => {
    setLoaded((current) => current && { ...current, eeprom: { ...current.eeprom, [id]: bytes } })
  }

  /** Write the edited EEPROM of `id` into its running board. */
  const applyEeprom = (id: string) => {
    const bytes = loadedRef.current?.eeprom[id]
    if (!bytes) return
    post({ type: 'eeprom', id, eeprom: [...bytes] })
    setRunningEeprom((current) => current && { ...current, [id]: bytes })
    setStatus(`${programName(id)} EEPROM applied to the running AVR`)
  }

  /** Gives the firmware worker the port it pushes output timelines to a screen's render worker on. */
  const connectRenderer = (screen: string, port: MessagePort) => post({ type: 'renderer', screen, port }, [port])

  /** New source frame for the boards (a copy is transferred); null = no source (the default grey picture). An encoder
   *  signal sends no raster: the boards get the page encoder's frames (the raster is sent again when the signal model
   *  is chosen). */
  const postSource = (pixels: Uint8ClampedArray | null) => {
    if (!workerRef.current) return
    const transfer = sourceSignalRef.current === 'model' ? pixels?.slice() ?? null : null
    post({ type: 'source', pixels: transfer?.buffer ?? null, signal: sourceSignalRef.current }, transfer ? [transfer.buffer] : [])
  }

  // Another source signal: the boards get the current frame made that way.
  useEffect(() => {
    if (sourceSignalRef.current === sourceSignal) return
    sourceSignalRef.current = sourceSignal
    postSource(sourcePixelsRef.current)
  }, [sourceSignal, sourcePixelsRef])

  // Snapshot rate only: the firmware keeps running in real time in the worker.
  useEffect(() => {
    uiFpsRef.current = uiFps
    workerRef.current?.postMessage({ type: 'fps', fps: uiFps } satisfies LabRequest)
  }, [uiFps])

  useEffect(() => {
    cpuStatsRef.current = cpuStats
    workerRef.current?.postMessage({ type: 'details', status: cpuStats } satisfies LabRequest)
  }, [cpuStats])

  useEffect(() => () => workerRef.current?.terminate(), [])

  /** Virtual joystick controls held down (keymapDriver.ts), for every board's buttons. */
  const setControls = (controls: number) => post({ type: 'controls', controls })

  return {
    loaded, loading, snapshot, running, droppedFrames, runningEeprom,
    loadFirmware, chainFirmware, loadChain, reorderScreens, removeScreen, start, pause, toggle, reset, setProgramHex, reloadProgramHex, setProgramEeprom, applyEeprom, connectRenderer, postSource,
    setControls,
  }
}

export type LabRuntimeApi = ReturnType<typeof useLabRuntime>
