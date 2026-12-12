import { parsePortPin } from '../../core/ports'
import { OUTPUT } from './boardOutput'
import type { BoardDriver, BoardOutput, PinWave } from './boardDriver'

const PIXEL_SIGNALS = ['rgbIntensity', 'rgbBlue', 'rgbGreen', 'rgbRed'] as const
/** Output code bits 0 / 1: PB1 vertical sync (VIDEO_VSYNC_PIN, VGA modes) and the SYNC net (OC1B: line or composite sync). */
const SYNC_SIGNALS = ['vsync', 'sync'] as const
const VCC = 5
const PIN_OHMS = 25
const PULL_UP_OHMS = 35_000
const RGB_LOAD_OHMS = 75
const RGB_PULL_DOWN_OHMS = 1000
const RGB_BIT_OHMS = 2200
const INTENSITY_OHMS = 3300

const outputConductance = 1 / RGB_LOAD_OHMS + 1 / RGB_PULL_DOWN_OHMS
const colorConductance = 1 / (RGB_BIT_OHMS + PIN_OHMS)
const intensityConductance = 1 / (INTENSITY_OHMS + PIN_OHMS)
const maximumColor = VCC * (colorConductance + intensityConductance) / (outputConductance + colorConductance + intensityConductance)

const timerHigh = (wave: PinWave, cycle: number) => {
  const phase = (((cycle - wave.origin) % wave.period) + wave.period) % wave.period
  return (phase < wave.high) !== wave.inverted
}

const signals = {
  rgbIntensity: { role: 'video DAC', note: 'shared low-intensity bit of the 4-bit RGBI resistor network' },
  rgbBlue: { role: 'video DAC', note: 'blue bit of the 4-bit RGBI resistor network' },
  rgbGreen: { role: 'video DAC', note: 'green bit of the 4-bit RGBI resistor network' },
  rgbRed: { role: 'video DAC', note: 'red bit of the 4-bit RGBI resistor network' },
  vsync: { role: 'video DAC', note: 'separate vertical sync (VGA modes) to the AVGA monitor; its timing is detected dynamically' },
  sync: { role: 'video DAC', note: 'SYNC net (Timer1 OC1B): composite sync (PAL) or horizontal sync (VGA) to the AVGA monitor' },
} as const

/** AVGA's 4-bit RGBI resistor DAC and separate sync pins, read from firmware/avga/AVGA/avga.png. */
export const dacAvgaDriver: BoardDriver = {
  name: 'dac-avga',
  description: '4-bit RGBI resistor DAC and two independent sync pins for the AVGA monitor',
  signals,
  generator: true,
  create(wiring, mcu): BoardOutput {
    const { ports } = mcu
    const pinOf = (signal: string) => Object.entries(wiring.pins).find(([, name]) => name === signal)?.[0]
    const resolve = (signal: string) => mcu.resolve(parsePortPin(pinOf(signal) ?? ''))
    const pixelBits = PIXEL_SIGNALS.map(resolve)
    const syncPins = SYNC_SIGNALS.map(pinOf)
    const syncBits = syncPins.map((pin) => mcu.resolve(parsePortPin(pin ?? '')))
    const watchedPorts = new Uint8Array(ports.length)
    for (const bit of [...pixelBits, ...syncBits]) if (bit) watchedPorts[bit.index] |= bit.mask
    const pinHigh = (bit: { index: number; mask: number } | null) => {
      if (!bit) return false
      return (ports[bit.index] & bit.mask) !== 0
    }
    const branch = (bit: { index: number; mask: number } | null, resistor: number) => {
      if (!bit) return { conductance: 0, current: 0 }
      const high = pinHigh(bit)
      const driven = (mcu.ddr(bit.index) & bit.mask) !== 0
      if (!driven && !high) return { conductance: 0, current: 0 }
      const conductance = 1 / (resistor + (driven ? PIN_OHMS : PULL_UP_OHMS))
      return { conductance, current: high ? VCC * conductance : 0 }
    }
    const channelLevel = (colorBit: number) => {
      const color = branch(pixelBits[colorBit], RGB_BIT_OHMS)
      const intensity = branch(pixelBits[0], INTENSITY_OHMS)
      const voltage = (color.current + intensity.current) / (outputConductance + color.conductance + intensity.conductance)
      return Math.round((voltage / maximumColor) * 255)
    }
    const edgePins = syncPins.filter((pin): pin is string => pin !== undefined)

    return {
      active: pixelBits.every((bit) => bit !== null) && syncBits.some((bit) => bit !== null),
      watchedPorts,
      watchedDdrs: watchedPorts,
      watchesTimers: true,
      edgePins,
      writeDelayCycles: 1,
      output(out) {
        const red = channelLevel(3)
        const green = channelLevel(2)
        const blue = channelLevel(1)
        const packedRgb = (red << 16) | (green << 8) | blue

        const cycle = mcu.cycle()
        const syncState = syncPins.reduce((state, pin, index) => {
          const bit = syncBits[index]
          const driven = bit !== null && (mcu.ddr(bit.index) & bit.mask) !== 0
          const wave = pin && driven ? mcu.wave(pin) : null
          const high = wave ? timerHigh(wave, cycle) : pinHigh(bit)
          return high ? state | (1 << index) : state
        }, 0)

        out.code = OUTPUT.avgaRgb | syncState
        out.level = packedRgb
        out.level2 = 0
        out.period = 0
        out.duty = 0
        out.origin = 0
        out.slots = 0
      },
      channel: () => null,
    }
  },
}
