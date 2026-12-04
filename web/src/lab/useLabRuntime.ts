import { useEffect, useRef, useState } from 'react'
import { erasedEeprom } from '../avr-emulator/avrBoard'
import { parseEepromHex } from '../avr-emulator/ihex'
import type { LabSnapshot, RunState } from '../avr-emulator/labRuntime'
import type { LabReply, LabRequest } from '../avr-emulator/labWorker'
import { firmwareEntry, readFirmwareFile } from './manifests'
import { resolveLab, runtimePrograms, type BoardOverrides, type LabConfig } from './labConfig'

/**
 * The loaded firmware and its emulators, for the UI: loads a firmware folder (its flash and EEPROM images, from the
 * paths in its firmware.json) on the chosen boards, and drives the firmware worker (labWorker.ts) that runs one
 * board worker per program. The UI only sees program ids, names and snapshots.
 */

/** A firmware as loaded: resolved programs, the flash image of each and where it came from, edited EEPROMs. */
export type LoadedFirmware = {
  lab: LabConfig
  overrides: BoardOverrides
  hex: Record<string, string>
  /** Origin of each flash image (firmware.json file or an uploaded file). */
  hexSource: Record<string, string>
  eeprom: Record<string, Uint8Array<ArrayBuffer>>
}

/** The firmware chosen last, remembered in this browser. */
const STORAGE_KEY = 'analog-video-lab:firmware'
export type StoredFirmware = { folder: string; boards: BoardOverrides }

export function storedFirmware(): StoredFirmware | null {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as StoredFirmware | null
    return value && typeof value.folder === 'string' ? { folder: value.folder, boards: value.boards ?? {} } : null
  } catch {
    return null
  }
}

function storeFirmware(value: StoredFirmware) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)) } catch { /* storage unavailable */ }
}

/** EEPROM image text -> bytes of an EEPROM of `size` (missing bytes stay erased). */
export function eepromFromHex(text: string, size: number): Uint8Array<ArrayBuffer> {
  const bytes = erasedEeprom(size)
  bytes.set(parseEepromHex(text, size))
  return bytes
}

export function useLabRuntime({ setStatus, uiFps, cpuStats, sourcePixelsRef }: {
  setStatus: (message: string) => void
  uiFps: number
  /** The CPU stats view is open: snapshots carry the boards' CPU state (otherwise it is not taken). */
  cpuStats: boolean
  /** Latest source frame, handed to a new firmware worker. */
  sourcePixelsRef: { readonly current: Uint8ClampedArray | null }
}) {
  const [loaded, setLoadedState] = useState<LoadedFirmware | null>(null)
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
    if (sourcePixelsRef.current) {
      const transfer = sourcePixelsRef.current.slice()
      post({ type: 'source', pixels: transfer.buffer }, [transfer.buffer])
    }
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
  const loadFirmware = async (folder: string, overrides: BoardOverrides = {}, startAfter = false, remember = true): Promise<boolean> => {
    const entry = firmwareEntry(folder)
    if (!entry) {
      setStatus(`Firmware ${folder} not found`)
      return false
    }
    const lab = resolveLab(entry, overrides)
    if (lab.errors > 0) {
      setStatus(`${entry.manifest.name} cannot run: ${lab.errors} error${lab.errors > 1 ? 's' : ''} (see the Firmware Loader panel)`)
      return false
    }
    setLoading(true)
    try {
      const images = await Promise.all(lab.programs.map(async (program) => {
        const { hex, eeprom } = program.manifest
        const size = program.mcu?.eepromBytes ?? 64
        return {
          id: program.id,
          hex: await readFirmwareFile(folder, hex),
          eeprom: eeprom ? eepromFromHex(await readFirmwareFile(folder, eeprom), size) : erasedEeprom(size),
        }
      }))
      stopWorker()
      setLoaded(() => ({
        lab,
        overrides,
        hex: Object.fromEntries(images.map((image) => [image.id, image.hex])),
        hexSource: Object.fromEntries(lab.programs.map((program) => [program.id, program.manifest.hex])),
        eeprom: Object.fromEntries(images.map((image) => [image.id, image.eeprom])),
      }))
      if (remember) storeFirmware({ folder, boards: overrides })
      const boards = [...new Set(lab.programs.map((program) => program.board?.name ?? program.boardId))].join(', ')
      setStatus(`${entry.manifest.name} loaded on ${boards}${lab.warnings ? ` · ${lab.warnings} warning${lab.warnings > 1 ? 's' : ''}` : ''}`)
      if (startAfter) start()
      return true
    } catch (error) {
      setStatus(`Cannot load ${entry.manifest.name}: ${error instanceof Error ? error.message : String(error)}`)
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
      setProgramHex(id, await readFirmwareFile(current.lab.entry.folder, program.manifest.hex), program.manifest.hex)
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

  /** Gives the firmware worker the port it pushes mux timelines to a screen's render worker on. */
  const connectRenderer = (screen: string, port: MessagePort) => post({ type: 'renderer', screen, port }, [port])

  /** New source frame for the boards (a copy is transferred); null = no source (the default grey picture). */
  const postSource = (pixels: Uint8ClampedArray | null) => {
    if (!workerRef.current) return
    if (!pixels) {
      post({ type: 'source', pixels: null })
      return
    }
    const transfer = pixels.slice()
    post({ type: 'source', pixels: transfer.buffer }, [transfer.buffer])
  }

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

  return {
    loaded, loading, snapshot, running, droppedFrames, runningEeprom,
    loadFirmware, start, pause, toggle, reset, setProgramHex, reloadProgramHex, setProgramEeprom, applyEeprom, connectRenderer, postSource,
  }
}

export type LabRuntimeApi = ReturnType<typeof useLabRuntime>
