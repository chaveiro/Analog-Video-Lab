import { parsePortPin } from '../avr-emulator/mcu'
import { OUTPUT } from './boardOutput'
import type { BoardDriver, BoardOutput, PinWave } from './boardDriver'

/**
 * avr-ntsc board (hardware/avr-ntsc, Sagar G V 2014): an ATmega16 at 14.31818 MHz (4 × the NTSC colour subcarrier)
 * whose pins are summed into the video output (the TV's 75R) by resistors, with no video input and no mux:
 * - luma: a 4-bit R-2R ladder (330R, legs 2 × 330R) from PA0-PA3 (PA3 at the output end, the other end 2 × 330R to
 *   GND); the firmware keeps PORTA0-3 high and switches DDRA0-3, so a 0 bit is an input with its pull-up, not 0 V;
 * - sync: PD5 (OC1A, Timer1 fast PWM) through 1K;
 * - chroma: a 74LS195 shift register, its J / /K fed back from QD, loaded with 1100 while SHIFT/LD (PD7) is low and
 *   shifting on every clock after: a ring counter whose outputs QA-QD are the four phases of a 3.58 MHz square wave,
 *   90° apart (QB one clock after QA). Each phase goes through 560R and a 1N4148 into the output; a PA4-PA7 pin on
 *   its 560R / diode node (board.json `chromaGateA`..`D`: QA on PA4 ... QD on PA7 as built, the schematic drawing them
 *   the other way round) blocks it while driven low and lets it through while an input (PORTA4-7 low, DDRA4-7
 *   switched): the firmware's DDRA high nibble is the colour, 0xE (PA4's phase alone) the burst.
 *
 * The register's clock is not drawn on the schematic: the crystal's full-swing oscillator (the CKOPT fuse the
 * project asks for) is taken to clock it in step with the CPU, one shift per CPU cycle (inferred). Model (read from the
 * schematic, not measured): AVR pins 5 V / 0 V through 25R, pull-ups 35K, 74LS195 outputs 3.4 V / 0 V, 1N4148
 * Is 4 nA, n 2; the network is solved for the output voltage. The output is a `levelWave`: the four voltages of the
 * ring's four states, one CPU cycle each from the cycle PD7 went high; a DC level (`levelDac`) when every state gives
 * the same voltage or the ring is not shifting.
 */

const VCC = 5
/** AVR output pin resistance and pull-up (datasheet typical). */
const PIN_OHMS = 25
const PULL_UP_OHMS = 35_000
/** R-2R ladder: R, and a leg (2R: two 330R in series). */
const LADDER_R = 330
const LADDER_LEG = 2 * LADDER_R
const SYNC_OHMS = 1000
const PHASE_OHMS = 560
/** TV input termination. */
const LOAD_OHMS = 75
/** 74LS195 output high (typical). */
const RING_HIGH = 3.4
/** 1N4148 (Shockley): saturation current, ideality × thermal voltage. */
const DIODE_IS = 4e-9
const DIODE_NVT = 2 * 0.02585
const LUMA_BITS = 4
const PHASES = ['A', 'B', 'C', 'D'] as const
/** Ring states (QA..QD as bits 0..3) after 0..3 shifts of the loaded 1100 (QA = QB = 1); QA takes QD on a shift. */
const RING_STATES = [0b0011, 0b0110, 0b1100, 0b1001]
/** The loaded value (SHIFT/LD low: loads on every clock). */
const RING_LOADED = RING_STATES[0]

/** A pin as a source: driven high / low, input with pull-up, input (open). */
const PIN_HIGH = 0
const PIN_LOW = 1
const PIN_PULL_UP = 2
const PIN_OPEN = 3
const pinVolts = [VCC, 0, VCC, 0]
const pinOhms = [PIN_OHMS, PIN_OHMS, PULL_UP_OHMS, Infinity]

const diodeAmps = (volts: number) => DIODE_IS * (Math.exp(Math.min(volts, 2) / DIODE_NVT) - 1)

/** Root of a decreasing function on [low, high] by bisection. */
function root(f: (x: number) => number, low = -1, high = VCC + 1): number {
  for (let step = 0; step < 48; step++) {
    const middle = (low + high) / 2
    if (f(middle) > 0) low = middle
    else high = middle
  }
  return (low + high) / 2
}

/** Thévenin source (volts, ohms) of the luma ladder at the output for the four leg pins' states (PA0 first). */
function lumaThevenin(states: readonly number[]): [number, number] {
  /** A source and a conductance to ground combined with another source. */
  const parallel = ([v1, r1]: [number, number], [v2, r2]: [number, number]): [number, number] => {
    if (!Number.isFinite(r2)) return [v1, r1]
    if (!Number.isFinite(r1)) return [v2, r2]
    const g = 1 / r1 + 1 / r2
    return [(v1 / r1 + v2 / r2) / g, 1 / g]
  }
  const leg = (state: number): [number, number] => [pinVolts[state], pinOhms[state] + LADDER_LEG]
  // N0: 2R to GND and leg 0; then R to N1 and leg 1, ..., N3 = the output.
  let source = parallel([0, LADDER_LEG], leg(states[0]))
  for (let bit = 1; bit < LUMA_BITS; bit++) source = parallel([source[0], source[1] + LADDER_R], leg(states[bit]))
  return source
}

/**
 * Output voltage: the luma ladder (Thévenin), the sync pin through 1K, the phases whose ring output is `high` and
 * whose gate pin is in `gates` state through 560R and a diode, into 75R.
 */
function outputVolts(luma: [number, number], sync: number, gates: readonly number[], high: readonly boolean[]): number {
  /** Current from a phase node into the output at `volts`: the node settles where the 560R (and its pin) feed the diode. */
  const phaseAmps = (phase: number, volts: number) => {
    const ring = high[phase] ? RING_HIGH : 0
    const pin = gates[phase]
    const g = 1 / pinOhms[pin]
    const node = root((v) => (ring - v) / PHASE_OHMS + (pinVolts[pin] - v) * g - diodeAmps(v - volts))
    return diodeAmps(node - volts)
  }
  return root((volts) => {
    let amps = (luma[0] - volts) / luma[1] - volts / LOAD_OHMS
    if (sync !== PIN_OPEN) amps += (pinVolts[sync] - volts) / (pinOhms[sync] + SYNC_OHMS)
    for (let phase = 0; phase < PHASES.length; phase++) amps += phaseAmps(phase, volts)
    return amps
  })
}

const waveHigh = (wave: PinWave, cycle: number) => {
  const phase = (((cycle - wave.origin) % wave.period) + wave.period) % wave.period
  return (phase < wave.high) !== wave.inverted
}

export const dacAvrNtscDriver: BoardDriver = {
  name: 'dac-avr-ntsc',
  description: 'PORTA R-2R luma ladder and four 74LS195 ring-counter colour phases gated by PORTA directions, OC1A sync through 1K, summed into the output',
  signals: {
    ...Object.fromEntries(Array.from({ length: LUMA_BITS }, (_, bit) => [`lumaDac${bit}`, { role: 'video DAC', note: `luma ladder bit ${bit} (R-2R, driven high or an input)` }])),
    ...Object.fromEntries(PHASES.map((phase) => [`chromaGate${phase}`, { role: 'DAC select', note: `driven low blocks ring output Q${phase}; an input lets it through 560R and a diode` }])),
    syncPwm: { role: 'video DAC', note: 'Timer1 OC1A through 1K: low = sync' },
    ringLoad: { role: 'DAC select', note: '74LS195 SHIFT/LD: low loads 1100, high shifts at the CPU clock (the colour phases)' },
  },
  generator: true,
  create(wiring, mcu): BoardOutput {
    const { ports } = mcu
    const pinOf = (signal: string) => Object.entries(wiring.pins).find(([, name]) => name === signal)?.[0]
    const resolve = (signal: string) => mcu.resolve(parsePortPin(pinOf(signal) ?? ''))
    const lumaBits = Array.from({ length: LUMA_BITS }, (_, bit) => resolve(`lumaDac${bit}`))
    const gateBits = PHASES.map((phase) => resolve(`chromaGate${phase}`))
    const syncPin = pinOf('syncPwm')
    const syncBit = resolve('syncPwm')
    const loadBit = resolve('ringLoad')
    const active = syncBit !== null
    const watchedPorts = new Uint8Array(ports.length)
    for (const bit of [...lumaBits, ...gateBits, syncBit, loadBit]) if (bit) watchedPorts[bit.index] |= bit.mask
    /** A pin's state from its PORT and DDR bits (not wired: open). */
    const pinState = (bit: { index: number; mask: number } | null) => {
      if (!bit) return PIN_OPEN
      const high = (ports[bit.index] & bit.mask) !== 0
      return (mcu.ddr(bit.index) & bit.mask) !== 0 ? (high ? PIN_HIGH : PIN_LOW) : (high ? PIN_PULL_UP : PIN_OPEN)
    }
    /** Output voltage by network state, computed once. */
    const solved = new Map<number, number>()
    const lumaSources = new Map<number, [number, number]>()
    const lumaStates = new Array<number>(LUMA_BITS)
    const gateStates = new Array<number>(PHASES.length)
    const ringHigh = new Array<boolean>(PHASES.length)
    const voltsOf = (luma: number, sync: number, gates: number, ring: number) => {
      const key = luma | (gates << 8) | (sync << 16) | (ring << 18)
      let volts = solved.get(key)
      if (volts === undefined) {
        for (let bit = 0; bit < LUMA_BITS; bit++) lumaStates[bit] = (luma >> (2 * bit)) & 3
        let source = lumaSources.get(luma)
        if (!source) {
          source = lumaThevenin(lumaStates)
          lumaSources.set(luma, source)
        }
        for (let phase = 0; phase < PHASES.length; phase++) {
          gateStates[phase] = (gates >> (2 * phase)) & 3
          ringHigh[phase] = ((ring >> phase) & 1) === 1
        }
        volts = outputVolts(source, sync, gateStates, ringHigh)
        solved.set(key, volts)
      }
      return volts
    }
    /** The ring: shifting since CPU cycle `ringOrigin`, or holding `ringStatic` (loaded, or cleared at power-up). */
    let ringShifting = false
    let ringOrigin = 0
    let ringStatic = 0
    const slots = new Float64Array(RING_STATES.length)

    return {
      active,
      watchedPorts,
      // The colour gates and the luma bits are switched by their DDR bits.
      watchedDdrs: watchedPorts,
      watchesTimers: true,
      // The sync PWM is laid out edge by edge (a few edges per line).
      edgePins: syncPin ? [syncPin] : [],
      // OUT changes the port pins at the end of its cycle.
      writeDelayCycles: 1,
      output(out) {
        const cycle = mcu.cycle()
        // SHIFT/LD reads high unless driven low (a TTL input left open is high).
        const loading = loadBit !== null && pinState(loadBit) === PIN_LOW
        if (loading) {
          ringShifting = false
          ringStatic = RING_LOADED
        } else if (!ringShifting && ringStatic === RING_LOADED) {
          ringShifting = true
          ringOrigin = cycle
        }
        let luma = 0
        for (let bit = 0; bit < LUMA_BITS; bit++) luma |= pinState(lumaBits[bit]) << (2 * bit)
        let gates = 0
        for (let phase = 0; phase < PHASES.length; phase++) gates |= pinState(gateBits[phase]) << (2 * phase)
        const wave = syncPin ? mcu.wave(syncPin) : null
        const sync = wave ? (waveHigh(wave, cycle) ? PIN_HIGH : PIN_LOW) : pinState(syncBit)
        out.level2 = 0
        out.duty = 0
        if (!ringShifting) {
          out.code = OUTPUT.levelDac
          out.level = voltsOf(luma, sync, gates, ringStatic)
          out.period = 0
          out.origin = 0
          out.slots = 0
          return
        }
        let sum = 0
        let varies = false
        for (let slot = 0; slot < RING_STATES.length; slot++) {
          slots[slot] = voltsOf(luma, sync, gates, RING_STATES[slot])
          sum += slots[slot]
          if (slots[slot] !== slots[0]) varies = true
        }
        out.level = sum / RING_STATES.length
        if (!varies) {
          out.code = OUTPUT.levelDac
          out.period = 0
          out.origin = 0
          out.slots = 0
          return
        }
        out.code = OUTPUT.levelWave
        out.period = RING_STATES.length
        out.origin = ringOrigin
        out.slots = RING_STATES.length
        for (let slot = 0; slot < RING_STATES.length; slot++) out.wave[slot] = slots[slot]
      },
      channel: () => null,
    }
  },
}
