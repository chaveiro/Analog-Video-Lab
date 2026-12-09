import { parsePortPin } from '../avr-emulator/mcu'
import { OUTPUT } from './boardOutput'
import type { BoardDriver, BoardOutput, PinWave } from './boardDriver'

/**
 * Phasor board (hardware/phasor, Linus Åkesson 2010): no video input and no mux. PORTD drives two 4-bit R-2R DACs
 * (2K / 1K: PD0-PD3 = DAC A, PD4-PD7 = DAC B), each into a node with 2K to VCC and 442R to ground, then 442R into
 * the base of a BC547 emitter follower; the two emitters are tied together into the video output (the TV's 75R),
 * so the output is the higher base minus Vbe. A 1N4148 from each base to a Timer1 output pin (OC1B for A, OC1A for B)
 * pulls that base down to a diode drop while the pin is low: with the timer making complementary 2-cycle-high /
 * 2-cycle-low square waves, the output alternates between the two DACs at 17.73447 MHz / 4 = the PAL colour
 * subcarrier, and the firmware only writes the two levels.
 *
 * Model (read from the schematic, not measured): ideal ladder (Thévenin 1K, VCC · n / 16), the node divider, no
 * base current (the 442R into the base carries a few tens of µA), Vbe 0.65 V, diode drop 0.6 V; the output never
 * goes below 0 V (both transistors off). The output is a `levelPair`: the two levels, the timer period and duty and
 * where a period starts; a DC level (`levelDac`) when both DACs hold the same value or the timer is not running.
 */

const VCC = 5
/** R-2R ladder (2K / 1K) seen from its output. */
const LADDER_OHMS = 1000
const PULL_UP_OHMS = 2000
const PULL_DOWN_OHMS = 442
const VBE = 0.65
const DIODE_DROP = 0.6
/** Longest timer period the driver lays out cycle by cycle. */
const MAX_PERIOD = 64
const DAC_BITS = 4
/**
 * The Timer1 gate edges lead the DAC levels by part of a CPU cycle (the diodes are driven straight from the OC1A /
 * OC1B pins, the levels go through the R-2R ladders and the base networks). Edge for edge, the timer's square wave
 * would sit half a cycle from the burst (one-cycle DAC steps, centred mid-cycle): its carrier on the TV's U axis, and
 * every colour the firmware makes by swapping the two levels line by line (V on the TV) would cancel in the delay
 * line: the pink heart and the orange text of the greetings scene came out grey and olive. A lead turns the carrier
 * towards the burst phases (half a cycle: 45°, on them, as the firmware's design needs: U + V, −U − V on one line;
 * U − V, −U + V on the next). Read from captures of a real board, not measured: 3/8 of a cycle (34°, 21 ns) gives
 * their magenta-pink heart and blue-violet blobs (half a cycle: a crimson heart and red-violet blobs; a quarter:
 * blue-violet blobs but a greyish heart).
 */
const GATE_LEAD_CYCLES = 0.375

/** Base node voltage for DAC code `n`. */
const nodeVolts = (n: number) =>
  ((VCC * n) / (1 << DAC_BITS) / LADDER_OHMS + VCC / PULL_UP_OHMS) / (1 / LADDER_OHMS + 1 / PULL_UP_OHMS + 1 / PULL_DOWN_OHMS)
const NODE = Float64Array.from({ length: 1 << DAC_BITS }, (_, n) => nodeVolts(n))
const base = (n: number, enabled: boolean) => (enabled ? NODE[n] : Math.min(NODE[n], DIODE_DROP))
/** Video output for DAC codes a / b and whether each base is free (its timer pin high). */
const outputVolts = (a: number, b: number, enableA: boolean, enableB: boolean) => Math.max(0, Math.max(base(a, enableA), base(b, enableB)) - VBE)
/** Table index of the enable states (the DAC codes, A in the high nibble, are added to it). */
const enables = (enableA: boolean, enableB: boolean) => ((enableA ? 2 : 0) | (enableB ? 1 : 0)) << (2 * DAC_BITS)
/** Output for every enable state and pair of DAC codes. */
const LEVELS = Float64Array.from({ length: 4 << (2 * DAC_BITS) }, (_, index) => {
  const state = index >> (2 * DAC_BITS)
  const a = (index >> DAC_BITS) & ((1 << DAC_BITS) - 1)
  const b = index & ((1 << DAC_BITS) - 1)
  return outputVolts(a, b, (state & 2) !== 0, (state & 1) !== 0)
})

const waveHigh = (wave: PinWave, cycle: number) => {
  const phase = (((cycle - wave.origin) % wave.period) + wave.period) % wave.period
  return (phase < wave.high) !== wave.inverted
}

export const dacPhasorDriver: BoardDriver = {
  name: 'dac-phasor',
  description: 'Two 4-bit R-2R DACs on PORTD into diode-gated emitter followers; Timer1 OC1A / OC1B pick one every half colour subcarrier period',
  signals: {
    ...Object.fromEntries(Array.from({ length: DAC_BITS }, (_, bit) => [`videoDacA${bit}`, { role: 'video DAC', note: `DAC A bit ${bit} (R-2R ladder)` }])),
    ...Object.fromEntries(Array.from({ length: DAC_BITS }, (_, bit) => [`videoDacB${bit}`, { role: 'video DAC', note: `DAC B bit ${bit} (R-2R ladder)` }])),
    videoEnableA: { role: 'DAC select', note: 'low pulls DAC A\'s base down through a diode (Timer1 OC1B)' },
    videoEnableB: { role: 'DAC select', note: 'low pulls DAC B\'s base down through a diode (Timer1 OC1A)' },
  },
  generator: true,
  create(wiring, mcu): BoardOutput {
    const { ports } = mcu
    const pinOf = (signal: string) => Object.entries(wiring.pins).find(([, name]) => name === signal)?.[0]
    const resolve = (signal: string) => mcu.resolve(parsePortPin(pinOf(signal) ?? ''))
    const bitsA = Array.from({ length: DAC_BITS }, (_, bit) => resolve(`videoDacA${bit}`))
    const bitsB = Array.from({ length: DAC_BITS }, (_, bit) => resolve(`videoDacB${bit}`))
    const enablePinA = pinOf('videoEnableA')
    const enablePinB = pinOf('videoEnableB')
    const enableA = resolve('videoEnableA')
    const enableB = resolve('videoEnableB')
    const active = [...bitsA, ...bitsB].every((bit) => bit !== null)
    const watchedPorts = new Uint8Array(ports.length)
    for (const bit of [...bitsA, ...bitsB, enableA, enableB]) if (bit) watchedPorts[bit.index] |= bit.mask
    const bitHigh = (bit: { index: number; mask: number } | null) => bit !== null && (ports[bit.index] & bit.mask) !== 0
    /** A DAC on consecutive bits of one port (PD0-3, PD4-7) reads as a shift; otherwise bit by bit. */
    const reader = (bits: readonly ({ index: number; mask: number } | null)[]) => {
      const first = bits[0]
      const shift = first ? Math.log2(first.mask) : -1
      if (first && bits.every((bit, index) => bit?.index === first.index && bit.mask === 1 << (shift + index))) {
        return () => (ports[first.index] >> shift) & ((1 << DAC_BITS) - 1)
      }
      return () => {
        let value = 0
        for (let index = 0; index < bits.length; index++) if (bitHigh(bits[index])) value |= 1 << index
        return value
      }
    }
    const codeA = reader(bitsA)
    const codeB = reader(bitsB)
    const slots = new Float64Array(MAX_PERIOD)
    /** Per cycle of the timer period: which bases are free (bit 1: A, bit 0: B), kept until the waveforms or the
     *  static enable levels change. */
    const pattern = new Uint8Array(MAX_PERIOD)
    let patternWaveA: PinWave | null = null
    let patternWaveB: PinWave | null = null
    let patternStatic = -1
    let patternPeriod = 0

    return {
      active,
      watchedPorts,
      watchesTimers: true,
      // OUT changes the port pins at the end of its cycle.
      writeDelayCycles: 1,
      output(out) {
        const dacs = (codeA() << DAC_BITS) | codeB()
        // An enable pin that is not wired leaves its DAC always free.
        const staticA = enablePinA ? bitHigh(enableA) : true
        const staticB = enablePinB ? bitHigh(enableB) : true
        const waveA = enablePinA ? mcu.wave(enablePinA) : null
        const waveB = enablePinB ? mcu.wave(enablePinB) : null
        out.code = OUTPUT.levelDac
        out.level = LEVELS[enables(staticA, staticB) + dacs]
        out.level2 = 0
        out.period = 0
        out.duty = 0
        out.origin = 0
        const wave = waveA ?? waveB
        if (!wave || wave.period > MAX_PERIOD || (waveA && waveB && waveA.period !== waveB.period)) return
        const period = wave.period
        const statics = (staticA ? 2 : 0) | (staticB ? 1 : 0)
        if (waveA !== patternWaveA || waveB !== patternWaveB || statics !== patternStatic) {
          patternWaveA = waveA
          patternWaveB = waveB
          patternStatic = statics
          patternPeriod = period
          for (let slot = 0; slot < period; slot++) {
            const cycle = wave.origin + slot
            pattern[slot] = enables(waveA ? waveHigh(waveA, cycle) : staticA, waveB ? waveHigh(waveB, cycle) : staticB) >> (2 * DAC_BITS)
          }
        }
        for (let slot = 0; slot < patternPeriod; slot++) slots[slot] = LEVELS[(pattern[slot] << (2 * DAC_BITS)) + dacs]
        // Two runs of equal levels per period make a level pair; one run is a DC level.
        let first = -1
        for (let slot = 0; slot < period && first < 0; slot++) if (slots[slot] !== slots[(slot + period - 1) % period]) first = slot
        if (first < 0) {
          out.level = slots[0]
          return
        }
        let second = first + 1
        while (second < first + period && slots[second % period] === slots[first]) second++
        let back = second + 1
        while (back < first + period && slots[back % period] === slots[second % period]) back++
        if (back !== first + period) {
          // More than two levels per period: their mean (not expected on this board).
          let sum = 0
          for (let slot = 0; slot < period; slot++) sum += slots[slot]
          out.level = sum / period
          return
        }
        out.code = OUTPUT.levelPair
        out.level = slots[first]
        out.level2 = slots[second % period]
        out.period = period
        out.duty = (second - first) / period
        out.origin = wave.origin + first - GATE_LEAD_CYCLES
      },
      channel: () => null,
    }
  },
}
