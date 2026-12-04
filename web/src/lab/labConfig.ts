import { NO_AUDIO_DRIVER, audioDriverNamed } from '../audio-driver/audioDrivers'
import { boardDriverNamed } from '../board-driver/boardDrivers'
import { mcuPortPins, mcuProfile, parsePortPin, type McuProfile } from '../avr-emulator/mcu'
import type { LabSnapshot, RuntimeProgram } from '../avr-emulator/labRuntime'
import { EMPTY_TIMELINE, type SignalChain } from '../video-driver/videoDriver'
import { videoDriverNamed } from '../video-driver/videoStandard'
import { BOARDS, type BoardManifest, type FirmwareEntry, type FirmwareProgram } from './manifests'
import { EMULATOR_SIGNALS, type SignalSupport } from './signals'
import { boardWiring, type BoardWiring } from './wiring'

/**
 * A firmware folder resolved for the emulator: each program (one AVR emulator, at most five) on its board (the
 * firmware's choice, or one the user picked), its signal path (input: the source, a TV screen or another
 * program; output: a TV screen), and the checks the Firmware Loader panel shows: firmware pins against the board, board
 * pins against the MCU, and every board signal against the emulator and the board's video / audio drivers.
 */

export const MAX_EMULATORS = 5
/** The Original picture, as a firmware input. */
export const SOURCE = 'source'
/** No video input: the board generates its own signal (e.g. the Phasor). */
export const NO_INPUT = 'none'
const TV = /^tv[1-5]$/
/** Board phase at power-up per program (source cycles), so boards really have to lock to their input
 *  (firmware/v41-encoder+decoder/sim/harness.py offs_e / offs_d for the first two). */
const START_PHASES = [123.45, 7.77, 61.3, 211.9, 33.1]

/** Board chosen per program id (the firmware's own board when absent). */
export type BoardOverrides = Record<string, string>

export type Severity = 'ok' | 'info' | 'warning' | 'error'
export type Issue = { severity: Exclude<Severity, 'ok'>; message: string }

/** One port: what the firmware expects there and what the board wires. */
export type PinCheck = {
  port: string
  firmware?: string
  board?: string
  dir?: string
  description?: string
  severity: Severity
  note: string
}
/** One board signal and what handles it. */
export type SignalCheck = {
  signal: string
  where: string
  handler: 'emulator' | 'board' | 'video' | 'audio' | null
  support?: SignalSupport
  severity: Severity
  note: string
}

export type LabProgram = {
  /** Position in firmware.json. */
  index: number
  manifest: FirmwareProgram
  id: string
  name: string
  boardId: string
  board: BoardManifest | undefined
  /** The board is the firmware's own. */
  defaultBoard: boolean
  /** The board's output stage, video and audio drivers (board.json; `none` = no audio switching). */
  boardDriver: string
  videoDriver: string
  audioDriver: string
  mcu: McuProfile | undefined
  /** TV screen it drives (tv1..tv5) and that screen's title. */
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
  videoDriver: string
  /** Programs in signal order: every program after the ones upstream of it. */
  programs: LabProgram[]
  /** Firmware-level issues (ids, inputs, outputs, drivers). */
  issues: Issue[]
  errors: number
  warnings: number
}

const issue = (severity: Issue['severity'], message: string): Issue => ({ severity, message })

/** clockHz for the UI: 10 MHz, 32.768 kHz. */
export const formatClock = (hz: number) => hz >= 1e6 ? `${+(hz / 1e6).toFixed(3)} MHz` : `${+(hz / 1e3).toFixed(3)} kHz`

/** Mux code of a channel through the select lines: the port value that picks it (board.json `code`). */
function selectCode(board: BoardManifest, channel: number): number | null {
  const bits = board.mux?.select.map((signal) => parsePortPin(board.pins.find((pin) => pin.signal === signal)?.port ?? ''))
  if (!bits || bits.some((bit) => !bit) || new Set(bits.map((bit) => bit?.port)).size !== 1) return null
  return bits.reduce((code, bit, index) => (channel >> index) & 1 ? code | (1 << (bit?.bit ?? 0)) : code, 0)
}

/** Mux signal -> the select-port values that pick it ('D:32'), or null without a mux on one port. */
function muxCodes(board: BoardManifest): Map<string, Set<string>> | null {
  if (!board.mux) return null
  const ports = new Set(board.mux.select.map((signal) => parsePortPin(board.pins.find((pin) => pin.signal === signal)?.port ?? '')?.port))
  const [port] = ports
  if (ports.size !== 1 || !port) return null
  const codes = new Map<string, Set<string>>()
  for (const input of board.mux.inputs) codes.set(input.signal, (codes.get(input.signal) ?? new Set()).add(`${port}:${input.code}`))
  return codes
}

/**
 * The board's mux selects every signal of the firmware's own board with the same port value, so the firmware's
 * mux writes pick the same inputs even when the select lines carry other names (V5 / V6 select wired in reverse).
 */
function sameMuxCodes(own: BoardManifest | undefined, board: BoardManifest): boolean {
  const expected = own && muxCodes(own)
  const actual = muxCodes(board)
  if (!expected || !actual) return false
  return [...expected].every(([signal, codes]) => [...codes].every((code) => actual.get(signal)?.has(code)))
}

function checkPins(program: FirmwareProgram, board: BoardManifest, mcu: McuProfile | undefined): PinCheck[] {
  const mcuPins = new Set(mcu ? mcuPortPins(mcu) : [])
  const boardPins = new Map(board.pins.map((pin) => [pin.port, pin]))
  const own = BOARDS.get(program.board)
  const ownSelect = new Set(own?.mux?.select ?? [])
  const boardSelect = new Set(board.mux?.select ?? [])
  const muxCompatible = sameMuxCodes(own, board)
  const ports = [...new Set([...Object.keys(program.pins), ...board.pins.map((pin) => pin.port)])]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  return ports.map((port): PinCheck => {
    const wanted = program.pins[port]
    const pin = boardPins.get(port)
    const base = { port, firmware: wanted, board: pin?.signal, dir: pin?.dir, description: pin?.description }
    const onMcu = pin?.dir === 'clock' || mcuPins.has(port)
    if (mcu && !onMcu) return { ...base, severity: wanted ? 'error' : 'warning', note: `${mcu.name} has no ${port}` }
    if (!wanted) return { ...base, severity: 'info', note: 'not used by the firmware' }
    if (!pin) return { ...base, severity: 'warning', note: `not wired on ${board.name}` }
    if (pin.signal !== wanted && muxCompatible && ownSelect.has(wanted) && boardSelect.has(pin.signal)) {
      return { ...base, severity: 'ok', note: `mux select (${pin.signal} here): same mux codes as ${own?.name}` }
    }
    if (pin.signal !== wanted) return { ...base, severity: 'warning', note: `board carries ${pin.signal}` }
    return { ...base, severity: 'ok', note: 'matches' }
  })
}

function checkSignals(board: BoardManifest): SignalCheck[] {
  const output = boardDriverNamed(board.boardDriver)
  const video = videoDriverNamed(board.videoDriver)
  const audio = board.audioDriver === NO_AUDIO_DRIVER ? undefined : audioDriverNamed(board.audioDriver)
  const handle = (signal: string, where: string): SignalCheck => {
    const emulator = EMULATOR_SIGNALS[signal]
    if (emulator) return { signal, where, handler: 'emulator', support: emulator, severity: 'ok', note: emulator.note }
    const boardSupport = output?.signals[signal]
    if (boardSupport) return { signal, where, handler: 'board', support: boardSupport, severity: 'ok', note: boardSupport.note }
    const videoSupport = video?.signals[signal]
    if (videoSupport) return { signal, where, handler: 'video', support: videoSupport, severity: 'ok', note: videoSupport.note }
    const audioSupport = audio?.signals[signal]
    if (audioSupport) return { signal, where, handler: 'audio', support: audioSupport, severity: 'ok', note: audioSupport.note }
    if (board.audioDriver === NO_AUDIO_DRIVER && signal.startsWith('audio')) {
      return { signal, where, handler: null, severity: 'info', note: 'audio control; the board uses no audio driver' }
    }
    return { signal, where, handler: null, severity: 'warning', note: `no driver handles it (board ${board.boardDriver}, video ${board.videoDriver}, audio ${board.audioDriver})` }
  }
  const checks = board.pins.map((pin) => handle(pin.signal, pin.port))
  for (const input of board.mux?.inputs ?? []) {
    const check = handle(input.signal, `mux ${input.channel}`)
    const expected = selectCode(board, Number(input.channel.slice(1)))
    if (check.severity === 'ok' && expected !== null && expected !== input.code) {
      checks.push({ ...check, severity: 'warning', note: `code ${input.code} but the select lines give ${expected}` })
    } else if (check.severity === 'ok' && input.signal === 'levelDac' && !input.dac) {
      checks.push({ ...check, severity: 'warning', note: 'no `dac` levels in board.json: modelled as 0 V' })
    } else checks.push(check)
  }
  return checks
}

/** Resolve a firmware folder with the user's board choices, and check it. */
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
    if (program.id === SOURCE || program.id === NO_INPUT || TV.test(program.id)) issues.push(issue('error', `Id ${program.id} is a screen name`))
    ids.add(program.id)
    if (!TV.test(program.output)) issues.push(issue('error', `${program.id}: output ${program.output} is not a TV screen (tv1..tv5)`))
    else if (outputs.has(program.output)) issues.push(issue('error', `${program.id}: ${program.output} is already the output of ${outputs.get(program.output)?.id}`))
    else outputs.set(program.output, program)
  }

  /** Program feeding `program`, or null for the source (or no input); undefined when the input is not valid. */
  const parentOf = (program: FirmwareProgram): FirmwareProgram | null | undefined => {
    if (program.input === SOURCE || program.input === NO_INPUT) return null
    if (TV.test(program.input)) return outputs.get(program.input)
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
    const mismatches = pins.filter((pin) => pin.severity === 'warning' || pin.severity === 'error').length
    if (mismatches) programIssues.push(issue('warning', `${mismatches} port${mismatches > 1 ? 's' : ''} differ from what the firmware expects on ${board?.name}`))
    return {
      index,
      manifest: program,
      id: program.id,
      name: program.name,
      boardId,
      board,
      defaultBoard: boardId === program.board,
      boardDriver: board?.boardDriver ?? '',
      videoDriver: board?.videoDriver ?? '',
      audioDriver,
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

  // One source feeds every board: they must share the video driver (the standard).
  const drivers = new Set(programs.filter((program) => program.board).map((program) => program.videoDriver))
  if (drivers.size > 1) issues.push(issue('error', `Boards use different video drivers (${[...drivers].join(', ')}); one source feeds them all`))
  const [videoDriver = ''] = drivers
  if (videoDriver && !videoDriverNamed(videoDriver)) issues.push(issue('error', `Unknown video driver ${videoDriver}`))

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
  }] : [])
}

/** Mux timelines from the source to a program's output (its TV screen). */
export function chainTimelines(snapshot: LabSnapshot | null, program: Pick<LabProgram, 'chain' | 'id'>): SignalChain {
  return [...program.chain, program.id].map((id) => snapshot?.boards[id]?.timeline ?? EMPTY_TIMELINE)
}
