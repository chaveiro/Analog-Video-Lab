import { OUTPUT } from '../drivers/board/boardOutput'
import type { BoardWiring, MuxChannelWiring, PortBit } from '../drivers/board/boardWiring'
import { muxInputCode } from '../drivers/board/mux4051'
import { parsePortPin } from '../core/ports'
import { NO_KEYMAP_DRIVER } from '../drivers/keymap/keymapDrivers'
import type { BoardManifest } from './manifests'

/** board.json → the board's wiring (`BoardWiring`, `drivers/board/boardWiring.ts`). */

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
