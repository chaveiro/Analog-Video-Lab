import { CPU, avrInstruction } from 'avr8js'
import { parseIntelHex } from './ihex'
import { mcuProfile, parsePortPin, type McuProfile, type TimerInterrupt } from './mcu'
import { EventLog } from './eventLog'
import { OUTPUT, isConnectedOutput } from '../board-driver/boardOutput'
import type { OutputTimeline } from '../board-driver/outputTimeline'
import type { VideoStandardDriver } from '../video-driver/videoDriver'
import { boardDriverNamed } from '../board-driver/boardDrivers'
import { createOutputState, type BoardMcu, type InputSlicer, type PinWave } from '../board-driver/boardDriver'
import type { BoardWiring, PortBit } from '../lab/wiring'
import type { AudioControlTimeline } from '../audio-driver/audioDriver'
import { AUDIO_HISTORY_FRAMES } from '../audio-driver/audioStage'

/**
 * One emulated board: an AVR core (avr8js plus the timing quirks of its MCU profile) running one firmware
 * program, wired as its board.json says. The core only knows MCU ports; the board driver (board.json
 * `boardDriver`: a 4051 mux, the Phasor DACs) turns port latches and timer outputs into the board's video output,
 * the wiring turns port bits into the other board signals (VCXO pull, audio controls), and the board driver makes
 * the board inputs (comparator, digital inputs) from the voltage the video driver gives at the board's video input:
 * the source, through the stages of the boards upstream (`inputStages`, fed with `feedInput`).
 */

/** Factory state: every EEPROM byte erased to 0xFF. */
export const erasedEeprom = (size = 64): Uint8Array<ArrayBuffer> => new Uint8Array(size).fill(0xff)
/** Same EEPROM contents (e.g. edited bytes vs. those held by the running AVR). */
export const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index])

/** What a board needs to run one firmware program. Plain data: it is posted to a board worker. */
export type BoardConfig = {
  id: string
  mcu: string
  clockHz: number
  hex: string
  eeprom: number[]
  wiring: BoardWiring
  /** Mux stages between the source and this board's video input (the boards upstream of it). */
  inputStages: number
  /** Board phase relative to the source at power-up, in source cycles. */
  startPhase: number
}

export type PortState = { name: string; value: number; ddr: number }

export type CoreStatus = {
  pc: number
  opcode: number
  cycles: number
  sreg: number
  sp: number
  registers: number[]
  /** Every MCU port: latched PORTx value and DDRx. */
  ports: PortState[]
  timer: number
  tifr: number
  timsk: number
  eear: number
  eedr: number
  /** Return addresses on the hardware stack, deepest reached, and overflows (oldest address lost). */
  stackDepth: number
  maxStackDepth: number
  stackOverflows: number
  watchdogResets: number
  /** Current board clock error from crystal + VCXO pull, in ppm. */
  clockErrorPpm: number
  /** Mux channel the select lines pick (X0..X7), null on a board without a mux. */
  muxChannel: number | null
}

/** Output switches and their source times: what a board downstream receives at its video input (a `levelPair`
 *  output is passed on as its mean DC level: the boards downstream do not see the carrier). */
export type OutputWrites = { cycles: Float64Array; codes: Uint8Array; levels: Float32Array }

/** One board's part of a snapshot, taken at source time `time`. */
export type BoardSnapshot = {
  time: number
  /** Mux timeline of the frame ending at `time`. */
  timeline: OutputTimeline
  /** Port writes since reset. */
  writes: number
  cycles: number
  valid: boolean
  /** CPU state; null unless asked for (the CPU stats view is open). */
  status: CoreStatus | null
  /** Audio driver controls over the same frame (absolute source cycles; the first entry holds at the frame start). */
  audio: AudioControlTimeline | null
}

export type Board = {
  readonly id: string
  /** Source time this board has reached. */
  time(): number
  setSource(pixels: Uint8ClampedArray | null): void
  /** Run until source time `until`; `length` is this step's span (time a paused board missed is skipped). */
  run(until: number, length: number): void
  /** Append mux switches (in time order) of upstream stage `stage` (0 = next to the source). */
  feedInput(stage: number, writes: OutputWrites): void
  /** Rewired into another chain: `stages` boards upstream now (their switches follow); the board runs on as it is. */
  setInputStages(stages: number): void
  /** This board's mux switches since the last call, for the boards downstream. */
  takeWrites(): OutputWrites
  /**
   * State for the UI with the output timeline of the frame ending at `at` (default: now). A `frozen` (paused)
   * board holds its latched video input, so its timeline is that input over the whole frame.
   */
  snapshot(at?: number, frozen?: boolean, withStatus?: boolean): BoardSnapshot
  /** Drop history older than the kept frames. */
  trim(): void
  setEeprom(eeprom: Uint8Array): void
  /** Program new flash and reset the core (EEPROM is kept). */
  loadFirmware(hex: string): void
}

const ERASED_FLASH_WORD = 0xffff
/** VCXO pull: high speeds the board clock up by 40 ppm, low slows it down (firmware/v41-encoder+decoder/sim/harness.py `d`). */
const VCXO_PULL = 40e-6
/** Crystal error of every board (firmware/v41-encoder+decoder/sim/harness.py `e0`). */
const CRYSTAL_ERROR = 0
/** WDTCR bit 3: watchdog enable; bits 2..0: prescaler. */
const WDE = 0x08
const WDP_MASK = 0x07
const OPCODE_RET = 0x9508
/** ACSR bit 5: analog comparator output, 1 when AIN0 > AIN1. */
const ACO = 0x20
/** EECR bit 0: EEPROM read enable. */
const EERE = 0x01
const EEPROM_ERASED = 0xff
/** Timer clock select = 001: the timer counts every CPU clock. */
const TIMER_CK = 0x01
/** Timer1 fast PWM modes the emulator runs: WGM 14 (TOP = ICR1) and 15 (TOP = OCR1A). */
const WGM_FAST_PWM_ICR = 14
const WGM_FAST_PWM_OCRA = 15
/** STS / ST to an extended I/O register: the new value takes effect when the 2-cycle instruction ends. */
const STORE_CYCLES = 2
/** The mux output follows a port write once the OUT instruction has completed. */
const MUX_SETTLE_CYCLES = 1
/** SEI and RETI: the AVR executes one more instruction before servicing an interrupt. */
const OPCODE_SEI = 0x9478
const OPCODE_RETI = 0x9518
/** History kept per board, in frames; snapshots carry one frame, which may end a few steps before the board's
 *  time (boards upstream run ahead of the ones they feed: up to the chain depth + 2 steps, each up to a frame long
 *  when the emulators fall behind real time, see labWorker.ts). */
const EVENT_HISTORY_FRAMES = 8

/**
 * A board's video input: the source through the output stages of the boards upstream (stage 0 next to the source), each
 * stage's switches replayed up to the board's time. Rewiring (another chain) only changes the stages: the board, its
 * CPU and its output carry on.
 */
class VideoInput {
  count = 0
  cycles: number[][] = []
  codes: number[][] = []
  levels: number[][] = []
  /** Next switch to apply, per stage. */
  next = new Int32Array(0)
  /** Mux code and level in force at each stage. */
  stageCodes = new Uint8Array(0)
  stageLevels = new Float32Array(0)

  constructor(stages: number) { this.rewire(stages) }

  /** `stages` stages, each passing the video through until switches of its new upstream board arrive. */
  rewire(stages: number) {
    this.count = stages
    this.cycles = Array.from({ length: stages }, () => [])
    this.codes = Array.from({ length: stages }, () => [])
    this.levels = Array.from({ length: stages }, () => [])
    this.next = new Int32Array(stages)
    this.stageCodes = new Uint8Array(stages).fill(OUTPUT.video)
    this.stageLevels = new Float32Array(stages)
  }

  /** Append the switches (in time order) of stage `stage`. */
  feed(stage: number, writes: OutputWrites) {
    if (stage >= this.count) return
    const cycles = this.cycles[stage]
    const codes = this.codes[stage]
    const levels = this.levels[stage]
    for (let index = 0; index < writes.cycles.length; index++) {
      cycles.push(writes.cycles[index])
      codes.push(writes.codes[index])
      levels.push(writes.levels[index])
    }
  }

  /** Apply every switch settled by source time `time`. */
  advance(time: number) {
    for (let stage = 0; stage < this.count; stage++) {
      const cycles = this.cycles[stage]
      let index = this.next[stage]
      while (index < cycles.length && cycles[index] + MUX_SETTLE_CYCLES <= time) {
        this.stageCodes[stage] = this.codes[stage][index]
        this.stageLevels[stage] = this.levels[stage][index]
        index++
      }
      this.next[stage] = index
    }
  }

  /** Drop the switches already applied. */
  trim() {
    for (let stage = 0; stage < this.count; stage++) {
      const applied = this.next[stage]
      if (applied === 0) continue
      this.cycles[stage].splice(0, applied)
      this.codes[stage].splice(0, applied)
      this.levels[stage].splice(0, applied)
      this.next[stage] = 0
    }
  }
}

type InterruptConfig = Parameters<CPU['setInterruptFlag']>[0]

/** Program `hex` into a flash array in place (avr8js keeps a byte view on the same buffer). */
function programFlash(flash: Uint16Array, hex: string) {
  const bytes = parseIntelHex(hex).bytes
  const words = new Uint16Array(bytes.length >> 1)
  for (let index = 0; index < words.length; index++) words[index] = bytes[index * 2] | (bytes[index * 2 + 1] << 8)
  flash.fill(ERASED_FLASH_WORD)
  flash.set(words.subarray(0, flash.length))
}

/** avr8js interrupt of a timer interrupt in the profile's flag / mask registers. */
const timerInterrupt = ({ vector, mask }: TimerInterrupt, tifr: number, timsk: number): InterruptConfig =>
  ({ address: vector, flagRegister: tifr, flagMask: mask, enableRegister: timsk, enableMask: mask })

/**
 * What runs on every instruction, in one object handed to module-level functions (as one shape for every
 * board, with its number fields unboxed): `time` is this board's source time, advancing with its own clock
 * (crystal error, VCXO pull) from its start phase; `clockScale` = source time per CPU cycle.
 */
type Core = {
  cpu: CPU
  time: number
  watchdogStart: number
  watchdogLimit: number
  clockScale: number
  timerWritten: boolean
  stackDepth: number
  maxStackDepth: number
  stackOverflows: number
  watchdogResets: number
  portWrites: number
  /** Timer0: its counter (data address), mode (kept up to date by the control register writes: `TIMER0_STOPPED`,
   *  `TIMER0_NORMAL` or `TIMER0_CTC`) and CTC top (OCR0A). */
  t0Tcnt: number
  t0Mode: number
  t0Top: number
  hardwareStack: number
  interruptExtraCycles: number
  timer0Overflow: InterruptConfig
  timer0Compare: InterruptConfig | null
  /** Watchdog / power-on reset. */
  reset: () => void
}

const TIMER0_STOPPED = 0
const TIMER0_NORMAL = 1
const TIMER0_CTC = 2

/** Advance Timer0 by `elapsed` CPU cycles: in CTC mode it counts 0..OCR0A and raises the compare interrupt as it
 *  clears, otherwise it raises the overflow interrupt as it wraps. */
function advanceTimer(core: Core, elapsed: number) {
  const mode = core.t0Mode
  if (mode === TIMER0_STOPPED) return
  const { cpu } = core
  const data = cpu.data
  const count = data[core.t0Tcnt]
  const next = count + elapsed
  if (mode === TIMER0_CTC) {
    const top = core.t0Top
    if (count <= top) {
      if (next > top) {
        data[core.t0Tcnt] = (next - top - 1) % (top + 1)
        cpu.setInterruptFlag(core.timer0Compare as InterruptConfig)
      } else data[core.t0Tcnt] = next
      return
    }
  }
  data[core.t0Tcnt] = next & 0xff
  if (next > 0xff) cpu.setInterruptFlag(core.timer0Overflow)
}

function pushReturnAddress(core: Core) {
  if (core.hardwareStack === 0) return
  core.stackDepth++
  if (core.stackDepth > core.hardwareStack) {
    core.stackOverflows++
    core.stackDepth = core.hardwareStack
  }
  if (core.stackDepth > core.maxStackDepth) core.maxStackDepth = core.stackDepth
}

/** Execute one instruction, then a pending interrupt, with the profile's timing. */
function stepInstruction(core: Core) {
  const { cpu } = core
  const opcode = cpu.progMem[cpu.pc]
  core.timerWritten = false
  const before = cpu.cycles
  avrInstruction(cpu)
  if (!core.timerWritten) advanceTimer(core, cpu.cycles - before)

  if ((opcode & 0xf000) === 0xd000) pushReturnAddress(core)
  else if ((opcode === OPCODE_RET || opcode === OPCODE_RETI) && core.stackDepth > 0) core.stackDepth--

  // No avr8js clock events are used, so `tick()` only matters when an interrupt is due.
  if (opcode !== OPCODE_SEI && opcode !== OPCODE_RETI && cpu.nextInterrupt >= 0 && cpu.interruptsEnabled) {
    const beforeInterrupt = cpu.cycles
    cpu.tick()
    cpu.cycles += core.interruptExtraCycles
    advanceTimer(core, cpu.cycles - beforeInterrupt)
    pushReturnAddress(core)
  }

  // A slower clock (positive error) stretches every cycle in source time.
  core.time += (cpu.cycles - before) * core.clockScale

  if (core.time - core.watchdogStart > core.watchdogLimit) {
    core.watchdogResets++
    core.reset()
  }
}

/** Copy of the events in the frame ending at source time `cycles` (later events are left out). */
function lastFrameEvents<T extends { cycle: number }>(events: T[], cycles: number, frameCycles: number): { events: T[]; before: T | undefined } {
  const fromCycle = cycles - frameCycles
  let end = events.length
  while (end > 0 && events[end - 1].cycle > cycles) end--
  let start = end
  while (start > 0 && events[start - 1].cycle >= fromCycle) start--
  return { events: events.slice(start, end), before: events[start - 1] }
}

export function createBoard(config: BoardConfig, driver: VideoStandardDriver): Board {
  const profile: McuProfile | undefined = mcuProfile(config.mcu)
  if (!profile) throw new Error(`No emulator profile for MCU ${config.mcu}`)
  const { io, ports: portDefs } = profile
  const { wiring } = config
  const portIndex = new Map(portDefs.map((port, index) => [port.name, index]))
  /** Port bit on this MCU, or null when the board wires a port the MCU does not have. */
  const resolve = (bit: PortBit | null) => {
    const index = bit ? portIndex.get(bit.port) : undefined
    return bit && index !== undefined && bit.bit < portDefs[index].bits ? { index, mask: 1 << bit.bit } : null
  }

  // --- Board wiring compiled to port indices and masks -------------------------------------------------------
  const vcxo = resolve(wiring.vcxoPull)
  const audioControls = wiring.audioControls.map(resolve)
  const audioPorts = new Uint8Array(portDefs.length)
  for (const bit of audioControls) if (bit) audioPorts[bit.index] = 1
  const hasAudio = audioControls.some((bit) => bit !== null)

  // --- State -------------------------------------------------------------------------------------------------
  const ports = new Uint8Array(portDefs.length)
  const flash = new Uint16Array(profile.flashWords)
  programFlash(flash, config.hex)
  const cpu = new CPU(flash, profile.dataBytes)
  const data = cpu.data
  const baseScale = driver.cyclesPerSecond / config.clockHz
  const watchdogBase = (profile.watchdogBaseMs * driver.cyclesPerSecond) / 1000
  const { timer0, timer1 } = profile
  const timer0Overflow = timerInterrupt(timer0.overflow, timer0.tifr, timer0.timsk)
  const timer0Compare = timer0.ctc ? timerInterrupt(timer0.ctc.compare, timer0.tifr, timer0.timsk) : null
  let eeprom = Uint8Array.from(config.eeprom)
  let sourcePixels: Uint8ClampedArray | null = null
  const TCNT0 = timer0.tcnt

  const bitHigh = (bit: { index: number; mask: number } | null) => bit !== null && (ports[bit.index] & bit.mask) !== 0
  const clockError = () => CRYSTAL_ERROR + (vcxo ? (bitHigh(vcxo) ? -VCXO_PULL : VCXO_PULL) : 0)
  const st: Core = {
    cpu,
    time: config.startPhase,
    watchdogStart: config.startPhase,
    watchdogLimit: Infinity,
    clockScale: baseScale * (1 + clockError()),
    timerWritten: false,
    stackDepth: 0,
    maxStackDepth: 0,
    stackOverflows: 0,
    watchdogResets: 0,
    portWrites: 0,
    t0Tcnt: TCNT0,
    t0Mode: TIMER0_STOPPED,
    t0Top: 0,
    hardwareStack: profile.hardwareStack,
    interruptExtraCycles: profile.interruptExtraCycles,
    timer0Overflow,
    timer0Compare,
    reset: () => undefined,
  }

  /** Timer0 mode from its control registers: they only change through these hooks and at reset. */
  const updateTimer0 = () => {
    const running = (data[timer0.clock.register] & timer0.clock.mask) === TIMER_CK
    const ctc = timer0.ctc !== undefined && (data[timer0.ctc.register] & timer0.ctc.mask) === timer0.ctc.value
    st.t0Mode = !running ? TIMER0_STOPPED : ctc ? TIMER0_CTC : TIMER0_NORMAL
    st.t0Top = timer0.ctc ? data[timer0.ctc.ocr] : 0
  }
  for (const register of [timer0.clock.register, timer0.ctc?.register, timer0.ctc?.ocr]) {
    if (register !== undefined) cpu.writeHooks[register] = (value) => { data[register] = value; updateTimer0(); return true }
  }

  // --- Timer1 output waveforms (OC1A / OC1B), worked out from its registers: no per-cycle work --------------
  /** CPU cycle at which the counter was (or would have been) 0; the count while stopped; the 16-bit TEMP. */
  let t1Origin = 0
  let t1Stopped = 0
  let t1Temp = 0
  let waveA: PinWave | null = null
  let waveB: PinWave | null = null
  const word = (low: number) => data[low] | (data[low + 1] << 8)
  const t1Running = () => timer1 !== undefined && (data[timer1.tccrB] & 0x07) === TIMER_CK
  const t1Mode = () => (timer1 ? (((data[timer1.tccrB] >> 3) & 0x03) << 2) | (data[timer1.tccrA] & 0x03) : 0)
  const t1Period = () => {
    if (!timer1) return 0x10000
    const mode = t1Mode()
    return mode === WGM_FAST_PWM_ICR ? word(timer1.icr) + 1 : mode === WGM_FAST_PWM_OCRA ? word(timer1.ocrA) + 1 : 0x10000
  }
  const t1Count = (cycle: number) => {
    if (!t1Running()) return t1Stopped
    const period = t1Period()
    return (((cycle - t1Origin) % period) + period) % period
  }
  const updateWaves = () => {
    waveA = null
    waveB = null
    if (!timer1 || !t1Running()) return
    const mode = t1Mode()
    if (mode !== WGM_FAST_PWM_ICR && mode !== WGM_FAST_PWM_OCRA) return
    const period = t1Period()
    const control = data[timer1.tccrA]
    // Fast PWM, COM1x = 10: high from BOTTOM up to the compare match (OCR1x + 1 cycles); 11: the inverse.
    const wave = (com: number, ocr: number): PinWave | null =>
      com >= 2 ? { origin: t1Origin, period, high: Math.min(word(ocr) + 1, period), inverted: com === 3 } : null
    waveA = mode === WGM_FAST_PWM_ICR ? wave((control >> 6) & 0x03, timer1.ocrA) : null
    waveB = wave((control >> 4) & 0x03, timer1.ocrB)
  }

  // --- Board output (board driver) -----------------------------------------------------------------------------
  const boardDriver = boardDriverNamed(wiring.boardDriver)
  if (!boardDriver) throw new Error(`No board driver ${wiring.boardDriver}`)
  const mcu: BoardMcu = {
    resolve: (bit) => resolve(bit ?? null),
    ports,
    wave: (pin) => (timer1 && pin === timer1.outputA ? waveA : timer1 && pin === timer1.outputB ? waveB : null),
  }
  const output = boardDriver.create(wiring, mcu)
  const outputState = createOutputState()
  const watchedPorts = output.watchedPorts

  /** Output switches on the source time axis (history), and those not yet handed to the boards downstream. */
  const events = new EventLog()
  let outCycles: number[] = []
  let outCodes: number[] = []
  let outLevels: number[] = []
  const record = () => {
    output.output(outputState)
    const { code, level } = outputState
    const time = output.writeDelayCycles === 0 ? st.time : st.time + output.writeDelayCycles * st.clockScale
    outCycles.push(time)
    if (code === OUTPUT.levelPair) {
      const { level2, duty } = outputState
      // Period and its start on the source time axis (`origin` is a CPU cycle; this instruction started at st.time).
      events.push(time, code, level, level2, outputState.period * st.clockScale, duty, st.time + (outputState.origin - cpu.cycles) * st.clockScale)
      outCodes.push(OUTPUT.levelDac)
      outLevels.push(level * duty + level2 * (1 - duty))
    } else {
      events.push(time, code, level)
      outCodes.push(code)
      outLevels.push(level)
    }
  }
  const timerChanged = () => {
    updateWaves()
    if (output.active && output.watchesTimers) record()
  }

  // Audio driver controls (one bit each), recorded when they change.
  const audioEvents: { cycle: number; value: number }[] = []
  let audioValue = -1
  const recordAudio = () => {
    let value = 0
    for (let index = 0; index < audioControls.length; index++) if (bitHigh(audioControls[index])) value |= 1 << index
    if (value === audioValue) return
    audioValue = value
    audioEvents.push({ cycle: st.time, value })
  }

  const onPortWrite = (index: number) => {
    st.portWrites++
    if (output.active && watchedPorts[index]) record()
    if (vcxo && vcxo.index === index) st.clockScale = baseScale * (1 + clockError())
    if (hasAudio && audioPorts[index]) recordAudio()
  }

  // Video input: the source through the upstream boards' output stages, replayed up to this board's time. Only composite
  // standards model it: with other standards the board has no video-derived inputs.
  const composite = driver.composite
  const input = new VideoInput(config.inputStages)
  const inputVoltage = () => {
    input.advance(st.time)
    return composite ? composite.inputVoltageAtCycle(sourcePixels, st.time, input.stageCodes, input.stageLevels, input.count) : 0
  }

  // Board inputs (board driver) from the voltage at the video input: the analog comparator and digital input pins.
  const plus = wiring.pins[profile.comparator.plus]
  const minus = wiring.pins[profile.comparator.minus]
  const comparator = composite && plus && minus ? boardDriver.comparator?.(plus, minus, composite.levels) ?? null : null
  const comparatorPins = new Set([profile.comparator.plus, profile.comparator.minus])
  const digitalInputs = portDefs.map(() => [] as { mask: number; slicer: InputSlicer }[])
  for (const [pin, signal] of Object.entries(wiring.inputs)) {
    if (!composite || comparatorPins.has(pin)) continue
    const bit = resolve(parsePortPin(pin))
    const slicer = boardDriver.digitalInput?.(signal, composite.levels)
    if (bit && slicer) digitalInputs[bit.index].push({ mask: bit.mask, slicer })
  }

  const reset = () => {
    data.fill(0, 0x20, profile.ioEnd)
    cpu.reset()
    updateTimer0()
    ports.fill(0)
    t1Origin = 0
    t1Stopped = 0
    t1Temp = 0
    updateWaves()
    st.clockScale = baseScale * (1 + clockError())
    st.watchdogLimit = Infinity
    // Every port is written low.
    st.portWrites += ports.length
    if (output.active) record()
    if (hasAudio) recordAudio()
    st.stackDepth = 0
    st.watchdogStart = st.time
  }

  // --- I/O hooks ---------------------------------------------------------------------------------------------
  portDefs.forEach((port, index) => {
    cpu.writeHooks[port.port] = (value) => { ports[index] = value & 0xff; onPortWrite(index); return true }
    cpu.readHooks[port.port] = () => ports[index]
    const inputs = digitalInputs[index]
    if (inputs.length > 0) {
      const inputMask = inputs.reduce((mask, input) => mask | input.mask, 0)
      cpu.readHooks[port.pin] = () => {
        const voltage = inputVoltage()
        let value = cpu.data[port.pin] & ~inputMask
        for (const input of inputs) if (input.slicer(voltage)) value |= input.mask
        return value
      }
    }
  })
  cpu.writeHooks[io.wdtcr] = (value) => {
    cpu.data[io.wdtcr] = value
    st.watchdogLimit = value & WDE ? watchdogBase * 2 ** (value & WDP_MASK) : Infinity
    return true
  }
  cpu.writeHooks[io.eear] = (value) => { data[io.eear] = value & profile.eearMask & 0xff; return true }
  const EEARH = io.eearh
  if (EEARH !== undefined) cpu.writeHooks[EEARH] = (value) => { data[EEARH] = value & (profile.eearMask >> 8); return true }
  cpu.writeHooks[io.eecr] = (value) => {
    if (value & EERE) {
      const address = EEARH === undefined ? data[io.eear] : data[io.eear] | (data[EEARH] << 8)
      data[io.eedr] = eeprom[address] ?? EEPROM_ERASED
      cpu.cycles += profile.eepromReadStallCycles
    }
    return true
  }
  // A TCNT0 write wins over the count of the writing instruction.
  cpu.writeHooks[TCNT0] = (value) => { data[TCNT0] = value; st.timerWritten = true; return true }
  cpu.writeHooks[timer0.timsk] = (value) => {
    data[timer0.timsk] = value
    cpu.updateInterruptEnable(timer0Overflow, value)
    if (timer0Compare) cpu.updateInterruptEnable(timer0Compare, value)
    return true
  }
  // Writing 1 to a TIFR bit clears it.
  cpu.writeHooks[timer0.tifr] = (value) => {
    cpu.clearInterruptByFlag(timer0Overflow, value)
    if (timer0Compare) cpu.clearInterruptByFlag(timer0Compare, value)
    return true
  }
  if (timer1) {
    // 16-bit registers: the high byte goes to TEMP, the low byte write stores both.
    for (const low of [timer1.tcnt, timer1.icr, timer1.ocrA, timer1.ocrB]) cpu.writeHooks[low + 1] = (value) => { t1Temp = value; return true }
    for (const low of [timer1.icr, timer1.ocrA, timer1.ocrB]) {
      cpu.writeHooks[low] = (value) => { data[low] = value; data[low + 1] = t1Temp; timerChanged(); return true }
    }
    cpu.writeHooks[timer1.tcnt] = (value) => {
      const count = (t1Temp << 8) | value
      // The count holds the new value from the end of the 2-cycle store on.
      if (t1Running()) t1Origin = cpu.cycles + STORE_CYCLES - count
      else t1Stopped = count
      timerChanged()
      return true
    }
    cpu.readHooks[timer1.tcnt] = () => {
      const count = t1Count(cpu.cycles + 1)
      t1Temp = count >> 8
      return count & 0xff
    }
    cpu.readHooks[timer1.tcnt + 1] = () => t1Temp
    cpu.writeHooks[timer1.tccrA] = (value) => { data[timer1.tccrA] = value; timerChanged(); return true }
    cpu.writeHooks[timer1.tccrB] = (value) => {
      const end = cpu.cycles + STORE_CYCLES
      const count = t1Count(end)
      data[timer1.tccrB] = value
      if (t1Running()) t1Origin = end - count
      else t1Stopped = count
      timerChanged()
      return true
    }
  }
  cpu.readHooks[io.acsr] = () => (data[io.acsr] & ~ACO) | (comparator && comparator(inputVoltage()) ? ACO : 0)
  cpu.onWatchdogReset = () => { st.watchdogStart = st.time }
  st.reset = reset

  const status = (): CoreStatus => ({
    pc: cpu.pc,
    opcode: cpu.progMem[cpu.pc & 0x7ffff] ?? 0,
    cycles: cpu.cycles,
    sreg: cpu.SREG,
    sp: cpu.SP,
    registers: [...cpu.data.slice(0, 32)],
    ports: portDefs.map((port, index) => ({ name: port.name, value: ports[index], ddr: cpu.data[port.ddr] })),
    timer: data[TCNT0],
    tifr: data[timer0.tifr],
    timsk: data[timer0.timsk],
    eear: EEARH === undefined ? data[io.eear] : data[io.eear] | (data[EEARH] << 8),
    eedr: data[io.eedr],
    stackDepth: st.stackDepth,
    maxStackDepth: st.maxStackDepth,
    stackOverflows: st.stackOverflows,
    watchdogResets: st.watchdogResets,
    clockErrorPpm: clockError() * 1e6,
    muxChannel: output.channel(),
  })

  return {
    id: config.id,
    time: () => st.time,
    setSource(pixels) { sourcePixels = pixels },
    run(until, length) {
      // Time spent paused is skipped (the chip was frozen, the watchdog too).
      const pausedFor = until - length - st.time
      if (pausedFor > 0) {
        st.time += pausedFor
        st.watchdogStart += pausedFor
      }
      while (st.time < until) stepInstruction(st)
    },
    feedInput(stage, writes) { input.feed(stage, writes) },
    setInputStages(stages) { input.rewire(stages) },
    takeWrites() {
      const writes = { cycles: Float64Array.from(outCycles), codes: Uint8Array.from(outCodes), levels: Float32Array.from(outLevels) }
      outCycles = []
      outCodes = []
      outLevels = []
      return writes
    },
    snapshot(at = st.time, frozen = false, withStatus = true) {
      let timeline: OutputTimeline
      if (frozen) {
        // A paused board holds its output: a level pair is shown as its mean level (the chip, timer included, is frozen).
        output.output(outputState)
        const latched = output.active ? outputState.code : OUTPUT.open
        const pair = latched === OUTPUT.levelPair
        const level = pair ? outputState.level * outputState.duty + outputState.level2 * (1 - outputState.duty)
          : latched === OUTPUT.levelDac ? outputState.level : 0
        timeline = { at: Float64Array.of(0), codes: Uint8Array.of(pair ? OUTPUT.levelDac : latched), levels: Float32Array.of(level) }
      } else {
        timeline = events.timeline(at, driver.frameCycles)
      }
      if (boardDriver.generator) {
        const frame = driver.frameCycles
        timeline.generator = true
        timeline.clock = { period: st.clockScale, origin: ((st.time % frame) + frame) % frame }
        timeline.seam = ((at % frame) + frame) % frame
      }
      let audio: AudioControlTimeline | null = null
      if (hasAudio) {
        const { events: changes, before } = lastFrameEvents(audioEvents, at, AUDIO_HISTORY_FRAMES * driver.frameCycles)
        const held = before ? [before, ...changes] : changes
        audio = { at: Float64Array.from(held, (change) => change.cycle), values: Uint8Array.from(held, (change) => change.value) }
      }
      return {
        time: at,
        timeline,
        writes: st.portWrites,
        cycles: cpu.cycles,
        valid: timeline.codes.some(isConnectedOutput),
        status: withStatus ? status() : null,
        audio,
      }
    },
    trim() {
      const from = st.time - EVENT_HISTORY_FRAMES * driver.frameCycles
      events.dropBefore(from)
      // Keep the audio control in force at the start of the kept history.
      let old = 0
      while (old < audioEvents.length && audioEvents[old].cycle < from) old++
      if (old > 1) audioEvents.splice(0, old - 1)
      input.trim()
    },
    setEeprom(bytes) { eeprom = bytes.slice() },
    loadFirmware(hex) {
      programFlash(cpu.progMem, hex)
      reset()
    },
  }
}
