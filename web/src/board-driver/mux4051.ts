import { MUX, type MuxCode } from '../video-driver/videoDriver'
import type { BoardDriver, BoardOutput } from './boardDriver'

/**
 * 4051 boards (V41, V5, V6, CV11): the MCU's select lines pick one of eight analog inputs (board.json `mux`); the
 * output is that input's signal (`MUX` id), a board DC level for a `levelDac` input (its `dac` bits select the
 * volts), or `open` for an unconnected channel. The video driver makes the inputs' voltages from the board's video
 * input.
 */
export const mux4051Driver: BoardDriver = {
  name: 'mux-4051',
  description: '4051 analog multiplexer: the select lines pick the board signal on one of eight inputs',
  signals: {
    muxA: { role: 'mux select', note: '4051 select A' },
    muxB: { role: 'mux select', note: '4051 select B' },
    muxC: { role: 'mux select', note: '4051 select C' },
  },
  generator: false,
  create(wiring, mcu): BoardOutput {
    const { ports } = mcu
    const select = wiring.mux?.select.map((bit) => mcu.resolve(bit)) ?? []
    const channels = wiring.mux?.channels.map((channel) => ({
      code: channel.code,
      dac: channel.dac ? { bits: channel.dac.bits.map((bit) => mcu.resolve(bit)), volts: channel.dac.volts } : null,
    })) ?? []
    const active = select.length > 0 && select.every((bit) => bit !== null)
    const watchedPorts = new Uint8Array(ports.length)
    for (const bit of select) if (bit) watchedPorts[bit.index] = 1
    for (const channel of channels) for (const bit of channel.dac?.bits ?? []) if (bit) watchedPorts[bit.index] = 1
    const bitHigh = (bit: { index: number; mask: number } | null) => bit !== null && (ports[bit.index] & bit.mask) !== 0

    const channel = () => {
      let value = 0
      for (let index = 0; index < select.length; index++) if (bitHigh(select[index])) value |= 1 << index
      return value
    }
    const dacLevel = (picked: number) => {
      const dac = channels[picked]?.dac
      if (!dac) return 0
      let value = 0
      for (let index = 0; index < dac.bits.length; index++) if (bitHigh(dac.bits[index])) value |= 1 << index
      return dac.volts[value] ?? 0
    }
    const codeOf = (picked: number): MuxCode => channels[picked]?.code ?? MUX.open

    return {
      active,
      watchedPorts,
      watchesTimers: false,
      writeDelayCycles: 0,
      output(out) {
        const picked = channel()
        const code = active ? codeOf(picked) : MUX.open
        out.code = code
        out.level = code === MUX.levelDac ? dacLevel(picked) : 0
        out.level2 = 0
        out.period = 0
        out.duty = 0
        out.origin = 0
      },
      channel: () => active ? channel() : null,
    }
  },
}
