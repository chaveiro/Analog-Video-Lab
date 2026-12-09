import { NO_AUDIO_DRIVER, audioDriverNamed } from '../drivers/audio/audioDrivers'
import { boardDriverNamed } from '../drivers/board/boardDrivers'
import { DEFAULT_KEYS, JOYSTICK_CONTROLS, controlIndex, isKeyCode, type JoystickControl, type KeymapPin } from '../drivers/keymap/keymapDriver'
import { NO_KEYMAP_DRIVER, keymapDriverNamed } from '../drivers/keymap/keymapDrivers'
import { mcuPortPins, type McuProfile } from '../emulator/mcu'
import { parsePortPin } from '../core/ports'
import type { SignalSupport } from '../core/signals'
import { BOARDS, type BoardManifest, type FirmwareProgram } from './manifests'
import { EMULATOR_SIGNALS } from './signals'

/**
 * The checks the Firmware Loader panel shows for a program on a board: the firmware's pins against the board's (and the
 * MCU's), every board signal against the emulator and the board's drivers, the firmware's keymap against the board's
 * buttons.
 */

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

export const issue = (severity: Issue['severity'], message: string): Issue => ({ severity, message })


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

export function checkPins(program: FirmwareProgram, board: BoardManifest, mcu: McuProfile | undefined): PinCheck[] {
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

export function checkSignals(board: BoardManifest): SignalCheck[] {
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
export function checkKeymap(program: FirmwareProgram, board: BoardManifest, signals: readonly SignalCheck[], issues: Issue[]): { keymap: KeymapPin[]; keys: Record<string, number> } {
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
