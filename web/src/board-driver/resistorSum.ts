import { parsePortPin } from '../avr-emulator/mcu'
import { OUTPUT } from './boardOutput'
import type { BoardDriver, BoardOutput } from './boardDriver'

/**
 * Resistor-summed video (e.g. the AVR TV Game, hardware/avr-tv-game): MCU pins, each through its series resistor
 * (board.json `ohms`), summed straight into the TV's 75R, with no video input and no mux: the classic two-resistor
 * AVR video, a sync pin (low = sync) and a picture pin (high = white). A pin driven high is 5 V through its resistor,
 * driven low 0 V, an input with its pull-up 5 V through 35K more, an open input nothing. Model (datasheet typical, not
 * measured): pins 25R. The output is a DC level (`levelDac`) that changes with the port writes.
 */

const VCC = 5
/** AVR output pin resistance and pull-up (datasheet typical). */
const PIN_OHMS = 25
const PULL_UP_OHMS = 35_000
/** TV input termination. */
const LOAD_OHMS = 75

const signals = {
  syncOut: { role: 'video DAC', note: 'through its series resistor (board.json ohms): low = sync' },
  videoOut: { role: 'video DAC', note: 'through its series resistor (board.json ohms): high = white' },
} as const

export const resistorSumDriver: BoardDriver = {
  name: 'resistor-sum',
  description: 'sync and picture pins summed through their series resistors (board.json ohms) into the TV\'s 75R',
  signals,
  generator: true,
  seriesResistors: true,
  create(wiring, mcu): BoardOutput {
    const { ports } = mcu
    const legs = Object.entries(wiring.pins).flatMap(([port, signal]) => {
      const bit = signal in signals ? mcu.resolve(parsePortPin(port)) : null
      const ohms = wiring.ohms[port]
      return bit && ohms !== undefined ? [{ ...bit, ohms }] : []
    })
    const watchedPorts = new Uint8Array(ports.length)
    for (const leg of legs) watchedPorts[leg.index] |= leg.mask
    return {
      active: legs.length > 0,
      watchedPorts,
      // A pin switched to an input (its pull-up or open) changes the output too.
      watchedDdrs: watchedPorts,
      watchesTimers: false,
      // OUT changes the port pins at the end of its cycle.
      writeDelayCycles: 1,
      output(out) {
        // Nodal sum at the output: sources (volts, conductance) into the load.
        let amps = 0
        let siemens = 1 / LOAD_OHMS
        for (const leg of legs) {
          const high = (ports[leg.index] & leg.mask) !== 0
          const driven = (mcu.ddr(leg.index) & leg.mask) !== 0
          if (!driven && !high) continue
          const g = 1 / (leg.ohms + (driven ? PIN_OHMS : PULL_UP_OHMS))
          siemens += g
          if (high) amps += VCC * g
        }
        out.code = OUTPUT.levelDac
        out.level = amps / siemens
        out.level2 = 0
        out.duty = 0
        out.period = 0
        out.origin = 0
        out.slots = 0
      },
      channel: () => null,
    }
  },
}
