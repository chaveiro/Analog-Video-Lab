import { OUTPUT, type OutputCode } from '../board-driver/boardOutput'
import { muxInputCode } from '../board-driver/mux4051'
import { parsePortPin } from '../avr-emulator/mcu'
import { NO_KEYMAP_DRIVER } from '../keymap-driver/keymapDrivers'
import type { BoardManifest } from './manifests'

/**
 * A board's wiring as the emulator uses it, compiled from board.json: which MCU port bit carries which board
 * signal, the mux select lines and the signal on every mux channel. Ports are fixed by the hardware, so a board
 * always runs with its own wiring; firmware.json `pins` only declare what the firmware expects (see validate).
 * Plain data: it is posted to the board workers.
 */

export type PortBit = { port: string; bit: number }
export type MuxChannelWiring = {
  /** Output code of the channel's signal, `OUTPUT.open` for an unconnected channel or a signal no driver models. */
  code: OutputCode
  /** Board DC level (`levelDac`): `bits` select one of `volts`. */
  dac: { bits: PortBit[]; volts: number[] } | null
}
export type BoardWiring = {
  board: string
  /** Board driver (board.json `boardDriver`): how the MCU outputs become the board's video output. */
  boardDriver: string
  /** Keymap driver (board.json `keymapDriver`, `none` without buttons): how a pressed button reaches its pin. */
  keymapDriver: string
  /** Wired MCU port pins: 'PB3' -> board signal. */
  pins: Record<string, string>
  /** Series resistors into the video output (board.json `ohms`), by port pin. */
  ohms: Record<string, number>
  /** Input pins ('PD2' -> signal), driven by the video driver where it models the signal. */
  inputs: Record<string, string>
  /** 4051 select lines (A, B, C, ...) and the signal on each of its channels (X0..X7). */
  mux: { select: PortBit[]; channels: MuxChannelWiring[] } | null
  /** VCXO pull output, if the board has one. */
  vcxoPull: PortBit | null
  /** Audio driver controls, in the driver's `controls` order (null = not on this board). */
  audioControls: (PortBit | null)[]
}

const NO_DAC = null

export function boardWiring(board: BoardManifest, audioControls: readonly string[] = []): BoardWiring {
  const portOf = new Map<string, PortBit>()
  const pins: Record<string, string> = {}
  const ohms: Record<string, number> = {}
  const inputs: Record<string, string> = {}
  for (const pin of board.pins) {
    const port = parsePortPin(pin.port)
    if (!port) continue
    pins[pin.port] = pin.signal
    if (pin.ohms !== undefined) ohms[pin.port] = pin.ohms
    portOf.set(pin.signal, port)
    if (pin.dir === 'in') inputs[pin.port] = pin.signal
  }

  let mux: BoardWiring['mux'] = null
  if (board.mux) {
    const select = board.mux.select.map((signal) => portOf.get(signal)).filter((port): port is PortBit => port !== undefined)
    const channels: MuxChannelWiring[] = Array.from({ length: 1 << select.length }, () => ({ code: OUTPUT.open, dac: NO_DAC }))
    if (select.length === board.mux.select.length) {
      for (const input of board.mux.inputs) {
        const channel = Number(input.channel.slice(1))
        const code = muxInputCode(input.signal)
        if (!(channel < channels.length) || code === null) continue
        const bits = input.dac?.bits.map((signal) => portOf.get(signal)).filter((port): port is PortBit => port !== undefined) ?? []
        channels[channel] = {
          code,
          dac: input.dac && bits.length === input.dac.bits.length ? { bits, volts: input.dac.volts } : NO_DAC,
        }
      }
    }
    mux = { select, channels }
  }

  return {
    board: board.id,
    boardDriver: board.boardDriver,
    keymapDriver: board.keymapDriver ?? NO_KEYMAP_DRIVER,
    pins,
    ohms,
    inputs,
    mux,
    vcxoPull: portOf.get('vcxoPull') ?? null,
    audioControls: audioControls.map((signal) => portOf.get(signal) ?? null),
  }
}
