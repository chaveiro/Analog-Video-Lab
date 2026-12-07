import { NO_AUDIO_DRIVER, audioDriverNamed } from '../audio-driver/audioDrivers'
import { boardDriverNamed } from '../board-driver/boardDrivers'
import { mcuPortPins, mcuProfile, parsePortPin, type McuProfile } from '../avr-emulator/mcu'
import type { LabSnapshot, RuntimeProgram } from '../avr-emulator/labRuntime'
import { EMPTY_TIMELINE, type OutputChain } from '../board-driver/outputTimeline'
import { PLANNED_VIDEO_DRIVERS, videoDriverNamed } from '../video-driver/videoDrivers'
import { NO_KEYMAP_DRIVER, keymapDriverNamed } from '../keymap-driver/keymapDrivers'
import { DEFAULT_KEYS, JOYSTICK_CONTROLS, controlIndex, isKeyCode, type JoystickControl, type KeymapPin } from '../keymap-driver/keymapDriver'
import { BOARDS, firmwareEntry, type BoardManifest, type FirmwareEntry, type FirmwareProgram } from './manifests'
import { EMULATOR_SIGNALS, type SignalSupport } from './signals'
import { boardWiring, type BoardWiring } from './wiring'

/**
 * A firmware folder resolved for the emulator: each program (one AVR emulator, at most five) on its board (the
 * firmware's choice, or one the user picked), its signal path (input: the source, a TV screen or another
 * program; output: a TV screen), and the checks the Firmware Loader panel shows: firmware pins against the board, board
 * pins against the MCU, and every board signal against the emulator and the board's video / audio drivers.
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
type ChainedProgram = FirmwareProgram & { folder?: string }

/**
 * Firmware chained one after the other (the first loaded, the others with "Add to chain"), as one firmware: each
 * chained one gets the next TV screens (its tvN shifted past the screens used so far), its `source` input becomes
 * the last screen of the chain so far (the highest TV), its other inputs follow the renumbering, and a program id
 * already used gets a number (encoder-2, title "Encoded 2"). Board choices are carried over to the new ids.
 */
export function chainEntry(links: readonly ChainLink[]): { entry: FirmwareEntry; overrides: BoardOverrides } | { error: string } {
  const programs: ChainedProgram[] = []
  const overrides: BoardOverrides = {}
  const names: string[] = []
  /** Screen number of a tvN name whatever the limit (resolveLab reports screens past it). */
  const screen = (name: string) => /^tv\d+$/.test(name) ? Number(name.slice(2)) : 0
  let first: FirmwareEntry | undefined
  for (const [index, link] of links.entries()) {
    const entry = firmwareEntry(link.folder)
    if (!entry) return { error: `Firmware ${link.folder} not found` }
    first ??= entry
    names.push(entry.manifest.name)
    const used = Math.max(0, ...programs.map((program) => screen(program.output)))
    const ids = new Set(programs.map((program) => program.id))
    // Copy number of this folder in the chain (2 for its second time, ...).
    const copy = links.slice(0, index + 1).filter((each) => each.folder === link.folder).length
    const renamed = new Map<string, { id: string; number: number | null }>()
    for (const program of entry.manifest.firmware) {
      if (!ids.has(program.id)) {
        renamed.set(program.id, { id: program.id, number: null })
        continue
      }
      let number = Math.max(2, copy)
      while (ids.has(`${program.id}-${number}`)) number++
      renamed.set(program.id, { id: `${program.id}-${number}`, number })
    }
    const shiftTv = (name: string) => screen(name) ? `tv${screen(name) + used}` : name
    for (const program of entry.manifest.firmware) {
      const { id, number } = renamed.get(program.id) ?? { id: program.id, number: null }
      const suffix = number === null ? '' : ` ${number}`
      const input = index === 0 ? program.input
        : program.input === SOURCE ? (used > 0 ? `tv${used}` : SOURCE)
          : program.input === NO_INPUT ? NO_INPUT
            : screen(program.input) ? shiftTv(program.input)
              : renamed.get(program.input)?.id ?? program.input
      programs.push({
        ...program,
        id,
        name: program.name + suffix,
        outputName: program.outputName === undefined ? undefined : program.outputName + suffix,
        input,
        output: index === 0 ? program.output : shiftTv(program.output),
        folder: link.folder,
      })
      const board = link.boards[program.id]
      if (board) overrides[id] = board
    }
  }
  if (!first) return { error: 'No firmware' }
  return {
    entry: {
      folder: links.map((link) => link.folder).join(','),
      path: first.path,
      manifest: { name: names.join(' → '), description: first.manifest.description, firmware: programs },
    },
    overrides,
  }
}

/**
 * The programs of `order` (program ids, in this order; the others are out of the chain): one linear chain, each
 * program on the next screen (tv1, tv2, ...) and fed by the screen on its left (the first one by the source); a
 * program with no video input (`none`, e.g. the Phasor) keeps none.
 */
export function linearOrder(entry: FirmwareEntry, order: readonly string[]): FirmwareEntry {
  const listed = order.flatMap((id) => entry.manifest.firmware.filter((program) => program.id === id))
  const firmware = listed.map((program, index) => ({
    ...program,
    input: program.input === NO_INPUT ? NO_INPUT : index === 0 ? SOURCE : `tv${index}`,
    output: `tv${index + 1}`,
  }))
  return { ...entry, manifest: { ...entry.manifest, firmware } }
}

/** The chained firmware as arranged by dragging TV screens and their ×: `order` lists the programs left in the
 *  chain, in screen order (one linear chain, see `linearOrder`); null: as the firmware wires them. */
export function arrangeChain(entry: FirmwareEntry, order: readonly string[] | null): FirmwareEntry {
  return order ? linearOrder(entry, order) : entry
}

/** `order` (see `arrangeChain`) after chaining another firmware: the last of `links` adds its programs after it,
 *  in their screen order. */
export function orderWithLastLink(order: readonly string[] | null, links: readonly ChainLink[]): string[] | null {
  if (!order) return null
  const chained = chainEntry(links)
  if ('error' in chained) return [...order]
  const added = firmwareEntry(links[links.length - 1].folder)?.manifest.firmware.length ?? 0
  const programs = added ? chained.entry.manifest.firmware.slice(-added) : []
  return [...order, ...programs.sort((a, b) => tvNumber(a.output) - tvNumber(b.output)).map((program) => program.id)]
}

/** Resolve a chain of firmware folders (one folder: that firmware), arranged by `order` if any, and check it; null
 *  if a folder is missing. */
export function resolveChain(links: readonly ChainLink[], order: readonly string[] | null = null): LabConfig | null {
  const chained = chainEntry(links)
  if ('error' in chained) return null
  return resolveLab(arrangeChain(chained.entry, order), chained.overrides)
}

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
  handler: 'emulator' | 'board' | 'audio' | 'keymap' | null
  support?: SignalSupport
  severity: Severity
  note: string
}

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
  const audio = board.audioDriver === NO_AUDIO_DRIVER ? undefined : audioDriverNamed(board.audioDriver)
  const keymapName = board.keymapDriver ?? NO_KEYMAP_DRIVER
  const keymap = keymapName === NO_KEYMAP_DRIVER ? undefined : keymapDriverNamed(keymapName)
  const handle = (signal: string, where: string): SignalCheck => {
    const emulator = EMULATOR_SIGNALS[signal]
    if (emulator) return { signal, where, handler: 'emulator', support: emulator, severity: 'ok', note: emulator.note }
    const boardSupport = output?.signals[signal]
    if (boardSupport) return { signal, where, handler: 'board', support: boardSupport, severity: 'ok', note: boardSupport.note }
    const audioSupport = audio?.signals[signal]
    if (audioSupport) return { signal, where, handler: 'audio', support: audioSupport, severity: 'ok', note: audioSupport.note }
    const keymapSupport = keymap?.signal(signal)
    if (keymapSupport) return { signal, where, handler: 'keymap', support: keymapSupport, severity: 'ok', note: keymapSupport.note }
    if (board.audioDriver === NO_AUDIO_DRIVER && signal.startsWith('audio')) {
      return { signal, where, handler: null, severity: 'info', note: 'audio control; the board uses no audio driver' }
    }
    return { signal, where, handler: null, severity: 'warning', note: `no driver handles it (board ${board.boardDriver}, audio ${board.audioDriver}, keymap ${keymapName})` }
  }
  const checks = board.pins.map((pin) => {
    const check = handle(pin.signal, pin.port)
    if (check.handler === 'board' && output?.seriesResistors && pin.ohms === undefined) {
      return { ...check, severity: 'warning' as const, note: `no series resistor (board.json ohms): ${board.boardDriver} leaves it out` }
    }
    return check
  })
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

/**
 * The firmware's keymap (firmware.json `keymap`: port -> joystick control) on `board`: each port must be a button the
 * board's keymap driver handles (`signals`); the keys are the controls' defaults unless `keys` gives another.
 */
function checkKeymap(program: FirmwareProgram, board: BoardManifest, signals: readonly SignalCheck[], issues: Issue[]): { keymap: KeymapPin[]; keys: Record<string, number> } {
  const keymap: KeymapPin[] = []
  const used = new Set<JoystickControl>()
  for (const [port, control] of Object.entries(program.keymap ?? {})) {
    const index = controlIndex(control)
    if (index < 0) {
      issues.push(issue('error', `${program.id} keymap ${port}: unknown control ${control} (${JOYSTICK_CONTROLS.join(', ')})`))
      continue
    }
    const bit = parsePortPin(port)
    const pin = board.pins.find((each) => each.port === port)
    const button = signals.some((check) => check.where === port && check.handler === 'keymap')
    if (!bit || !pin || !button) {
      issues.push(issue('warning', `${program.id} keymap ${port} (${control}): not a button on ${board.name}`))
      continue
    }
    keymap.push({ port: bit.port, bit: bit.bit, control: index })
    used.add(JOYSTICK_CONTROLS[index])
  }
  const keys: Record<string, number> = {}
  for (const control of used) keys[DEFAULT_KEYS[control]] = controlIndex(control)
  for (const [control, code] of Object.entries(program.keys ?? {})) {
    const index = controlIndex(control)
    if (index < 0 || !isKeyCode(code)) {
      issues.push(issue('error', `${program.id} keys: ${control} -> ${code} is not a control and a KeyboardEvent.code`))
      continue
    }
    if (!used.has(JOYSTICK_CONTROLS[index])) continue
    delete keys[DEFAULT_KEYS[JOYSTICK_CONTROLS[index]]]
    keys[code] = index
  }
  return { keymap, keys }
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
