import { NO_AUDIO_DRIVER, audioDriverNamed } from '../drivers/audio/audioDrivers'
import { boardDriverNamed } from '../drivers/board/boardDrivers'
import type { BoardWiring } from '../drivers/board/boardWiring'
import { EMPTY_TIMELINE, type OutputChain } from '../drivers/board/outputTimeline'
import type { KeymapPin } from '../drivers/keymap/keymapDriver'
import { NO_KEYMAP_DRIVER, keymapDriverNamed } from '../drivers/keymap/keymapDrivers'
import { PLANNED_VIDEO_DRIVERS, videoDriverNamed } from '../drivers/video/videoDrivers'
import { mcuProfile, type McuProfile } from '../emulator/mcu'
import type { LabSnapshot, RuntimeProgram } from '../runtime/labRuntime'
import { checkKeymap, checkPins, checkSignals, issue, type Issue, type PinCheck, type SignalCheck } from './boardChecks'
import { BOARDS, type BoardManifest, type FirmwareEntry, type FirmwareProgram } from './manifests'
import { boardWiring } from './wiring'

/**
 * A firmware folder resolved for the emulator: each program (one AVR emulator, at most five) on its board (the
 * firmware's choice, or one the user picked), its signal path (input: the source, a TV screen or another
 * program; output: a TV screen), and the checks the Firmware Loader panel shows: firmware pins against the board, board
 * pins against the MCU, and every board signal against the emulator and the board's video / audio drivers
 * (`boardChecks.ts`). Several firmware folders loaded as one chain: `firmwareChain.ts`.
 */

export const MAX_EMULATORS = 5
/** The Source TV picture, as a firmware input. */
export const SOURCE = 'source'
/** No video input: the board generates its own signal (e.g. the Phasor). */
export const NO_INPUT = 'none'
/** TV screen number of `name` (tv1 -> 1), or 0 when it is not a TV screen of the lab (tv1..tv`MAX_EMULATORS`). */
export const tvNumber = (name: string) => {
  const match = /^tv([1-9]\d*)$/.exec(name)
  const number = match ? Number(match[1]) : 0
  return number <= MAX_EMULATORS ? number : 0
}
const isTv = (name: string) => tvNumber(name) > 0
const TV_RANGE = `tv1..tv${MAX_EMULATORS}`
/** Board phase at power-up per program (source cycles), so boards really have to lock to their input
 *  (firmware/v41-encoder+decoder/sim/harness.py offs_e / offs_d for the first two). */
const START_PHASES = [123.45, 7.77, 61.3, 211.9, 33.1]

/** Board chosen per program id (the firmware's own board when absent). */
export type BoardOverrides = Record<string, string>

/** One firmware folder of the loaded chain, with its board choices (by its own program ids). */
export type ChainLink = { folder: string; boards: BoardOverrides }
/** A program of a chained firmware: renamed and renumbered, with the folder its images come from. */
export type ChainedProgram = FirmwareProgram & { folder?: string }

export type LabProgram = {
  /** Position in firmware.json. */
  index: number
  manifest: FirmwareProgram
  /** Firmware folder its flash / EEPROM images come from (a chained firmware's own). */
  folder: string
  id: string
  name: string
  boardId: string
  board: BoardManifest | undefined
  /** The board is the firmware's own. */
  defaultBoard: boolean
  /** The board's output stage, video, audio and keymap drivers (board.json; `none` = no audio switching, no
   *  buttons). */
  boardDriver: string
  videoDriver: string
  audioDriver: string
  keymapDriver: string
  /** Ports the virtual joystick presses (firmware.json `keymap`, on button pins of the board), and the key of each
   *  control they use (`KeyboardEvent.code` -> control index). */
  keymap: KeymapPin[]
  keys: Record<string, number>
  mcu: McuProfile | undefined
  /** TV screen it drives (tv1..tv`MAX_EMULATORS`) and that screen's title. */
  output: string
  title: string
  /** Programs upstream of it, source side first (its video input is the last one's output; [] = source). */
  chain: string[]
  wiring: BoardWiring | null
  pins: PinCheck[]
  signals: SignalCheck[]
  issues: Issue[]
}

export type LabConfig = {
  entry: FirmwareEntry
  /** The lab's standard: the source-side board's (the time axis every board shares, the scope, the Source TV's signal
   *  model); boards of other standards run on their own (`LabProgram.videoDriver`). */
  videoDriver: string
  /** Programs in signal order: every program after the ones upstream of it. */
  programs: LabProgram[]
  /** Firmware-level issues (ids, inputs, outputs, drivers). */
  issues: Issue[]
  errors: number
  warnings: number
}

/** clockHz for the UI: 10 MHz, 32.768 kHz. */
export const formatClock = (hz: number) => hz >= 1e6 ? `${+(hz / 1e6).toFixed(3)} MHz` : `${+(hz / 1e3).toFixed(3)} kHz`

export function resolveLab(entry: FirmwareEntry, overrides: BoardOverrides = {}): LabConfig {
  const { manifest } = entry
  const issues: Issue[] = []
  const list = manifest.firmware
  if (list.length === 0) issues.push(issue('error', 'No firmware programs'))
  if (list.length > MAX_EMULATORS) issues.push(issue('error', `${list.length} programs: the lab runs at most ${MAX_EMULATORS} emulators`))

  const ids = new Set<string>()
  const outputs = new Map<string, FirmwareProgram>()
  for (const program of list) {
    if (ids.has(program.id)) issues.push(issue('error', `Duplicate id ${program.id}`))
    if (program.id === SOURCE || program.id === NO_INPUT || /^tv\d+$/.test(program.id)) issues.push(issue('error', `Id ${program.id} is a screen name`))
    ids.add(program.id)
    if (!isTv(program.output)) issues.push(issue('error', `${program.id}: output ${program.output} is not a TV screen (${TV_RANGE})`))
    else if (outputs.has(program.output)) issues.push(issue('error', `${program.id}: ${program.output} is already the output of ${outputs.get(program.output)?.id}`))
    else outputs.set(program.output, program)
  }

  /** Program feeding `program`, or null for the source (or no input); undefined when the input is not valid. */
  const parentOf = (program: FirmwareProgram): FirmwareProgram | null | undefined => {
    if (program.input === SOURCE || program.input === NO_INPUT) return null
    if (isTv(program.input)) return outputs.get(program.input)
    return list.find((other) => other.id === program.input)
  }
  const chains = new Map<string, string[] | null>()
  const chainOf = (program: FirmwareProgram, seen: Set<string> = new Set()): string[] | null => {
    if (chains.has(program.id)) return chains.get(program.id) ?? null
    if (seen.has(program.id)) return null
    seen.add(program.id)
    const parent = parentOf(program)
    const chain = parent === null ? [] : parent === undefined ? null : (() => {
      const upstream = chainOf(parent, seen)
      return upstream && [...upstream, parent.id]
    })()
    chains.set(program.id, chain)
    return chain
  }
  for (const program of list) {
    if (chainOf(program) !== null) continue
    const parent = parentOf(program)
    issues.push(issue('error', parent === undefined
      ? `${program.id}: input ${program.input} is not source, none, a TV screen with a program, or a program id`
      : `${program.id}: input ${program.input} loops back to itself`))
  }

  const programs = list.map((program, index): LabProgram => {
    const programIssues: Issue[] = []
    const boardId = overrides[program.id] ?? program.board
    const board = BOARDS.get(boardId)
    const mcu = mcuProfile(program.mcu)
    if (!board) programIssues.push(issue('error', `Board ${boardId} not found in hardware/`))
    if (!mcu) programIssues.push(issue('error', `No emulator profile for MCU ${program.mcu}`))
    if (!(program.clockHz > 0)) programIssues.push(issue('error', 'clockHz must be positive'))
    const audioDriver = board?.audioDriver ?? NO_AUDIO_DRIVER
    const audio = audioDriver === NO_AUDIO_DRIVER ? null : audioDriverNamed(audioDriver)
    if (audio === undefined) programIssues.push(issue('error', `${board?.name}: unknown audio driver ${audioDriver}`))
    const output = board ? boardDriverNamed(board.boardDriver) : undefined
    if (board && !output) programIssues.push(issue('error', `${board.name}: unknown board driver ${board.boardDriver}`))
    if (board && output && output.name === 'mux-4051' && !board.mux) programIssues.push(issue('warning', `${board.name} has no mux: no video output`))
    if (output?.generator && program.input !== NO_INPUT) programIssues.push(issue('info', `${board?.name} makes its own video: input ${program.input} is not used`))
    const pins = board ? checkPins(program, board, mcu) : []
    const signals = board ? checkSignals(board) : []
    const keymapDriver = board?.keymapDriver ?? NO_KEYMAP_DRIVER
    if (keymapDriver !== NO_KEYMAP_DRIVER && !keymapDriverNamed(keymapDriver)) programIssues.push(issue('error', `${board?.name}: unknown keymap driver ${keymapDriver}`))
    const { keymap, keys } = board ? checkKeymap(program, board, signals, programIssues) : { keymap: [], keys: {} }
    const mismatches = pins.filter((pin) => pin.severity === 'warning' || pin.severity === 'error').length
    if (mismatches) programIssues.push(issue('warning', `${mismatches} port${mismatches > 1 ? 's' : ''} differ from what the firmware expects on ${board?.name}`))
    return {
      index,
      manifest: program,
      folder: (program as ChainedProgram).folder ?? entry.folder,
      id: program.id,
      name: program.name,
      boardId,
      board,
      defaultBoard: boardId === program.board,
      boardDriver: board?.boardDriver ?? '',
      videoDriver: board?.videoDriver ?? '',
      audioDriver,
      keymapDriver,
      keymap,
      keys,
      mcu,
      output: program.output,
      title: program.outputName ?? program.name,
      chain: chainOf(program) ?? [],
      wiring: board ? boardWiring(board, audio?.controls) : null,
      pins,
      signals,
      issues: programIssues,
    }
  }).sort((a, b) => a.chain.length - b.chain.length || a.index - b.index)

  // Each board runs on its own standard; the source-side board's is the lab's (the shared time axis, the scope, the
  // Source TV's signal model). Boards of another standard get the signal as it is, supported or not.
  const drivers = new Set(programs.filter((program) => program.board).map((program) => program.videoDriver))
  if (drivers.size > 1) issues.push(issue('warning', `Boards of different standards (${[...drivers].join(', ')}): each runs on its own and gets the others' signal as it is (it may not lock)`))
  const [videoDriver = ''] = drivers
  for (const name of drivers) {
    const planned = PLANNED_VIDEO_DRIVERS[name]
    if (planned) issues.push(issue('error', `Video driver ${name} (${planned.description}) is not implemented yet`))
    else if (name && !videoDriverNamed(name)) issues.push(issue('error', `Unknown video driver ${name}`))
  }

  const all = [...issues, ...programs.flatMap((program) => [
    ...program.issues,
    ...program.pins.filter((pin) => pin.severity === 'error').map((pin) => issue('error', `${program.id} ${pin.port}: ${pin.note}`)),
    ...program.signals.filter((signal) => signal.severity === 'warning').map((signal) => issue('warning', `${program.id} ${signal.signal}: ${signal.note}`)),
  ])]
  return {
    entry,
    videoDriver,
    programs,
    issues,
    errors: all.filter((each) => each.severity === 'error').length,
    warnings: all.filter((each) => each.severity === 'warning').length,
  }
}

/** Emulator configuration of a resolved firmware with its flash and EEPROM images. */
export function runtimePrograms(lab: LabConfig, hex: Record<string, string>, eeprom: Record<string, Uint8Array>): RuntimeProgram[] {
  const standards = labStandards(lab)
  return lab.programs.flatMap((program) => program.wiring ? [{
    id: program.id,
    mcu: program.manifest.mcu,
    clockHz: program.manifest.clockHz,
    hex: hex[program.id] ?? '',
    eeprom: [...(eeprom[program.id] ?? [])],
    wiring: program.wiring,
    inputStages: program.chain.length,
    startPhase: START_PHASES[program.index % START_PHASES.length],
    chain: program.chain,
    videoDriver: program.videoDriver,
    views: standards.filter((name) => name !== program.videoDriver),
    ...(program.keymap.length ? { keymap: program.keymap } : {}),
  }] : [])
}

/** Keys of a lab's virtual joystick (`KeyboardEvent.code` -> control index), every program's together. */
export const labKeys = (lab: LabConfig): Map<string, number> =>
  new Map(lab.programs.flatMap((program) => Object.entries(program.keys)))

/** The video standards of a lab's boards, the lab's own first. */
export const labStandards = (lab: LabConfig): string[] =>
  [...new Set([lab.videoDriver, ...lab.programs.map((program) => program.videoDriver)].filter(Boolean))]

/** A board on the path to a program's screen generates its whole signal (its board driver's `generator`: the
 *  Phasor, the AVR NTSC, the AVR TV Game): the screen decodes it with a TV receiver, digital model or exact (its view's
 *  `decoding`). */
export function generatedPath(lab: LabConfig | undefined, program: Pick<LabProgram, 'chain' | 'id'>): boolean {
  const byId = new Map(lab?.programs.map((each) => [each.id, each]))
  return [...program.chain, program.id].some((id) => {
    const each = byId.get(id)
    return each ? boardDriverNamed(each.boardDriver)?.generator === true : false
  })
}

/** Mux timelines from the source to a program's output (its TV screen), on standard `standard`'s time axis (each
 *  board's own timeline, or its view on that axis when the board is of another standard). */
export function chainTimelines(snapshot: LabSnapshot | null, program: Pick<LabProgram, 'chain' | 'id'>, standard: string): OutputChain {
  return [...program.chain, program.id].map((id) => {
    const part = snapshot?.boards[id]
    return part?.views?.[standard] ?? part?.timeline ?? EMPTY_TIMELINE
  })
}
