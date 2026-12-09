import type { OutputCode } from './boardOutput'

/**
 * A board's wiring as the emulator and the board drivers use it, compiled from board.json by the lab
 * (`lab/wiring.ts` `boardWiring`): which MCU port bit carries which board signal, the mux select lines and the signal
 * on every mux channel. Ports are fixed by the hardware, so a board always runs with its own wiring; firmware.json
 * `pins` only declare what the firmware expects. Plain data: it is posted to the board workers.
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
