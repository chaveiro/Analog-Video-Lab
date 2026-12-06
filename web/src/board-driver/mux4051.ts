import { OUTPUT, type OutputCode } from './boardOutput'
import type { BoardDriver, BoardOutput } from './boardDriver'

/** The 4051 inputs a board.json can wire (`mux.inputs[].signal`), as output codes. */
const MUX_INPUTS: Readonly<Record<string, OutputCode>> = {
  video: OUTPUT.video,
  black: OUTPUT.black,
  invertedBurst: OUTPUT.invertedBurst,
  invertedVideo: OUTPUT.invertedVideo,
  sync: OUTPUT.sync,
  levelDac: OUTPUT.levelDac,
}

/** Output code of a board.json mux input signal, or null for a signal the lab does not model. */
export const muxInputCode = (signal: string): OutputCode | null => MUX_INPUTS[signal] ?? null

/** White level comparator (V5 / V6 LM393 `whiteLevel`): high above this fraction of black → peak white (emulator
 *  value). */
const WHITE_LEVEL_FRACTION = 0.9

/**
 * 4051 boards (V41, V5, V6, CV11): the MCU's select lines pick one of eight analog inputs (board.json `mux`); the
 * output is that input's signal (an output code), a board DC level for a `levelDac` input (its `dac` bits select the
 * volts), or `open` for an unconnected channel. The video driver makes the inputs' voltages from the board's video
 * input. Their board inputs: a sync slicer on the MCU comparator (V41, CV11) or LM393 outputs on port pins (V5 / V6).
 */
export const mux4051Driver: BoardDriver = {
  name: 'mux-4051',
  description: '4051 analog multiplexer: the select lines pick the board signal on one of eight inputs',
  signals: {
    muxA: { role: 'mux select', note: '4051 select A' },
    muxB: { role: 'mux select', note: '4051 select B' },
    muxC: { role: 'mux select', note: '4051 select C' },
    video: { role: 'mux input', note: 'video as received' },
    black: { role: 'mux input', note: 'black level' },
    invertedBurst: { role: 'mux input', note: 'inverting path (inverted burst)' },
    invertedVideo: { role: 'mux input', note: 'inverting path (black ↔ peak white)' },
    sync: { role: 'mux input', note: 'sync tip level' },
    levelDac: { role: 'mux input', note: 'board DC level (board.json mux input `dac`)' },
    syncComparatorPlus: { role: 'comparator', note: 'sync slicer, comparator + (high above the slice level)' },
    syncComparatorMinus: { role: 'comparator', note: 'sync slicer, comparator − (slice level)' },
    syncLine: { role: 'digital input', note: 'sync comparator: high above the slice level' },
    whiteLevel: { role: 'digital input', note: 'white comparator: high above 90 % white' },
    clamp: { role: 'output', note: 'clamp pulse; observed, the clamps are ideal' },
    dataWindow: { role: 'output', note: 'data window; observed only' },
    scartSwitch: { role: 'output', note: 'SCART switching; observed only' },
    vcxoLocked: { role: 'output', note: 'lock indicator; observed only' },
  },
  generator: false,
  comparator: (plus, minus, levels) => plus === 'syncComparatorPlus' && minus === 'syncComparatorMinus'
    ? (voltage) => voltage >= levels.syncSlice : null,
  digitalInput(signal, levels) {
    if (signal === 'syncLine') return (voltage) => voltage >= levels.syncSlice
    if (signal !== 'whiteLevel') return null
    const threshold = levels.black + WHITE_LEVEL_FRACTION * (levels.peakWhite - levels.black)
    return (voltage) => voltage >= threshold
  },
  create(wiring, mcu): BoardOutput {
    const { ports } = mcu
    const select = wiring.mux?.select.map((bit) => mcu.resolve(bit)) ?? []
    const channels = wiring.mux?.channels.map((channel) => ({
      code: channel.code,
      dac: channel.dac ? { bits: channel.dac.bits.map((bit) => mcu.resolve(bit)), volts: channel.dac.volts } : null,
    })) ?? []
    const active = select.length > 0 && select.every((bit) => bit !== null)
    const watchedPorts = new Uint8Array(ports.length)
    for (const bit of select) if (bit) watchedPorts[bit.index] |= bit.mask
    for (const channel of channels) for (const bit of channel.dac?.bits ?? []) if (bit) watchedPorts[bit.index] |= bit.mask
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
    const codeOf = (picked: number): OutputCode => channels[picked]?.code ?? OUTPUT.open

    return {
      active,
      watchedPorts,
      watchesTimers: false,
      writeDelayCycles: 0,
      output(out) {
        const picked = channel()
        const code = active ? codeOf(picked) : OUTPUT.open
        out.code = code
        out.level = code === OUTPUT.levelDac ? dacLevel(picked) : 0
        out.level2 = 0
        out.period = 0
        out.duty = 0
        out.origin = 0
      },
      channel: () => active ? channel() : null,
    }
  },
}
