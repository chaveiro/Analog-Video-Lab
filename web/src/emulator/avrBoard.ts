import { CPU, avrInstruction } from 'avr8js'
import { parseIntelHex } from './ihex'
import { mcuProfile, type McuProfile, type TimerInterrupt } from './mcu'
import { parsePortPin } from '../core/ports'
import { EventLog } from './eventLog'
import { OUTPUT, isConnectedOutput, isPeriodicOutput } from '../drivers/board/boardOutput'
import type { OutputTimeline } from '../drivers/board/outputTimeline'
import { NO_SOURCE, type SourceInput, type VideoStandardDriver } from '../drivers/video/videoDriver'
import { videoDriverFor } from '../drivers/video/videoDrivers'
import { scaleTimeline } from '../drivers/board/outputTimeline'
import { boardDriverNamed } from '../drivers/board/boardDrivers'
import { createOutputState, type BoardMcu, type InputSlicer, type PinWave } from '../drivers/board/boardDriver'
import type { BoardWiring, PortBit } from '../drivers/board/boardWiring'
import type { AudioControlTimeline } from '../drivers/audio/audioDriver'
import { AUDIO_HISTORY_FRAMES } from '../drivers/audio/audioStage'
import type { KeymapPin } from '../drivers/keymap/keymapDriver'
import { keymapDriverNamed } from '../drivers/keymap/keymapDrivers'

/**
 * One emulated board: an AVR core (avr8js plus the timing quirks of its MCU profile) running one firmware
 * program, wired as its board.json says. The core only knows MCU ports; the board driver (board.json
 * `boardDriver`: a 4051 mux, the Phasor DACs) turns port latches and timer outputs into the board's video output,
 * the wiring turns port bits into the other board signals (VCXO pull, audio controls), and the board driver makes
 * the board inputs (comparator, digital inputs) from the voltage the video driver gives at the board's video input:
 * the source, through the stages of the boards upstream (`inputStages`, fed with `feedInput`).
 */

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
  /** Board phase relative to the source at power-up, in source cycles (the lab's time axis). */
  startPhase: number
  /** The board's video standard (board.json `videoDriver`): its time base, video input and output timeline. Default:
   *  the lab's (the time axis every board shares). */
  videoDriver?: string
  /** The lab's other standards: the snapshot also carries the output timeline on each one's time axis (`views`), for
   *  their screens and scope (boards of several standards in one chain). */
  views?: readonly string[]
  /** Ports the virtual joystick presses (firmware.json `keymap` on the board's buttons, see keymapDriver.ts). */
  keymap?: readonly KeymapPin[]
  /** A board downstream reads its output switches (`takeWrites`); default true. Without one, none are collected. */
  feeds?: boolean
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

/** Output switches and their source times (the lab's time axis): what a board downstream receives at its video input
 *  (a `levelPair` / `levelWave` output is passed on as its mean DC level: the boards downstream do not see the
 *  carrier). */
export type OutputWrites = { cycles: Float64Array; codes: Uint8Array; levels: Float32Array }

/** One board's part of a snapshot, taken at source time `time` (the lab's time axis). */
export type BoardSnapshot = {
  time: number
  /** Mux timeline of the frame ending at `time`, on the board's own standard. */
  timeline: OutputTimeline
  /** The same on the lab's other standards' time axes (`BoardConfig.views`), by video driver name. */
  views?: Record<string, OutputTimeline>
  /** Port writes since reset. */
  writes: number
  cycles: number
  valid: boolean
  /** CPU state; null unless asked for (the CPU stats view is open). */
  status: CoreStatus | null
  /** Audio driver controls over the same frame (absolute source cycles of the lab's time axis; the first entry holds at
   *  the frame start). */
  audio: AudioControlTimeline | null
}

export type Board = {
  readonly id: string
  /** Source time this board has reached. */
  time(): number
  setSource(source: SourceInput): void
  /** Run until source time `until`; `length` is this step's span (time a paused board missed is skipped). */
  run(until: number, length: number): void
  /** Append mux switches (in time order) of upstream stage `stage` (0 = next to the source). */
  feedInput(stage: number, writes: OutputWrites): void
  /** Rewired into another chain: `stages` boards upstream now (their switches follow); the board runs on as it is.
   *  `feeds`: a board downstream reads its switches. */
  setInputStages(stages: number, feeds?: boolean): void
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
  /** Virtual joystick controls held down (bit = index in `JOYSTICK_CONTROLS`): the keymap's buttons read pressed. */
  setControls(controls: number): void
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
/** Timer1 modes the emulator runs: fast PWM WGM 14 (TOP = ICR1) and 15 (TOP = OCR1A) with their output waveforms, and
 *  normal (WGM 0) and CTC (WGM 4, TOP = OCR1A) counting, with no pin outputs. */
const WGM_NORMAL = 0
const WGM_CTC_OCRA = 4
const WGM_FAST_PWM_ICR = 14
const WGM_FAST_PWM_OCRA = 15
/** STS / ST to an extended I/O register: the new value takes effect when the 2-cycle instruction ends. */
const STORE_CYCLES = 2
/** The mux output follows a port write once the OUT instruction has completed. */
const MUX_SETTLE_CYCLES = 1
/** SEI and RETI: the AVR executes one more instruction before servicing an interrupt. */
const OPCODE_SEI = 0x9478
const OPCODE_RETI = 0x9518
const OPCODE_SLEEP = 0x9588
/** A sleeping CPU's timers advance at most this many cycles per step (Timer0 events are found by stepping). */
const SLEEP_STEP_CYCLES = 64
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

  /** Append the switches (in time order) of stage `stage`, their cycles times `scale` (onto the board's time base). */
  feed(stage: number, writes: OutputWrites, scale = 1) {
    if (stage >= this.count) return
    const cycles = this.cycles[stage]
    const codes = this.codes[stage]
    const levels = this.levels[stage]
    for (let index = 0; index < writes.cycles.length; index++) {
      cycles.push(writes.cycles[index] * scale)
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
  /** CPU cycle `time` stands for (the start of the step being run). */
  timeCycle: number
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
  /** SLEEP: the enable bit (`sleepMask` in data address `sleepRegister`; 0: SLEEP does nothing), cycles to wake up,
   *  and whether the CPU sleeps (no instructions run until an interrupt). */
  sleepRegister: number
  sleepMask: number
  wakeCycles: number
  sleeping: boolean
  /** CPU cycle of the next timer event (Timer1 compare / overflow, a buffered compare value, a timer pin edge the
   *  board output follows), handled by `onEvent` once reached; Infinity: none. */
  nextEvent: number
  onEvent: () => void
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

/** CPU cycles until Timer0's next overflow or compare event (sleeping steps stop there). */
function timer0Remaining(core: Core): number {
  const count = core.cpu.data[core.t0Tcnt]
  return core.t0Mode === TIMER0_CTC && count <= core.t0Top ? core.t0Top - count + 1 : 0x100 - count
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

/** Execute one instruction (or, asleep, let the timers run), then a pending interrupt, with the profile's timing. */
function stepInstruction(core: Core) {
  const { cpu } = core
  const before = cpu.cycles
  let opcode = -1
  if (core.sleeping) {
    let elapsed = Math.min(SLEEP_STEP_CYCLES, Math.max(1, core.nextEvent - before))
    if (core.t0Mode !== TIMER0_STOPPED) elapsed = Math.min(elapsed, timer0Remaining(core))
    cpu.cycles += elapsed
    advanceTimer(core, elapsed)
  } else {
    opcode = cpu.progMem[cpu.pc]
    core.timerWritten = false
    avrInstruction(cpu)
    if (core.t0Mode !== TIMER0_STOPPED && !core.timerWritten) advanceTimer(core, cpu.cycles - before)

    if ((opcode & 0xf000) === 0xd000) pushReturnAddress(core)
    else if ((opcode === OPCODE_RET || opcode === OPCODE_RETI) && core.stackDepth > 0) core.stackDepth--
    else if (opcode === OPCODE_SLEEP && (cpu.data[core.sleepRegister] & core.sleepMask) !== 0) core.sleeping = true
  }
  if (cpu.cycles >= core.nextEvent) core.onEvent()

  // No avr8js clock events are used, so `tick()` only matters when an interrupt is due.
  if (cpu.nextInterrupt >= 0 && opcode !== OPCODE_SEI && opcode !== OPCODE_RETI && cpu.interruptsEnabled) {
    if (core.sleeping) {
      core.sleeping = false
      cpu.cycles += core.wakeCycles
      advanceTimer(core, core.wakeCycles)
    }
    const beforeInterrupt = cpu.cycles
    cpu.tick()
    cpu.cycles += core.interruptExtraCycles
    advanceTimer(core, cpu.cycles - beforeInterrupt)
    pushReturnAddress(core)
  }

  // A slower clock (positive error) stretches every cycle in source time.
  core.time += (cpu.cycles - before) * core.clockScale
  core.timeCycle = cpu.cycles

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

export function createBoard(config: BoardConfig, axis: VideoStandardDriver): Board {
  /** The board's own standard: every time inside the board is on its time base; the lab's time axis (`axis`, the cable
   *  every board shares) is converted at the board's edges (run, input, output writes, snapshots, audio): `toOwn`
   *  source cycles of its own per cycle of the lab's (1 on the lab's standard: no conversion). */
  const driver = config.videoDriver ? videoDriverFor(config.videoDriver) : axis
  const toOwn = driver.cyclesPerSecond / axis.cyclesPerSecond
  /** The lab's other standards, by name, for `views`. */
  const viewDrivers = [...new Set(config.views ?? [])].map((name) => [name, videoDriverFor(name)] as const).filter(([, view]) => view !== driver)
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
  let source: SourceInput = NO_SOURCE
  const TCNT0 = timer0.tcnt

  const bitHigh = (bit: { index: number; mask: number } | null) => bit !== null && (ports[bit.index] & bit.mask) !== 0
  const clockError = () => CRYSTAL_ERROR + (vcxo ? (bitHigh(vcxo) ? -VCXO_PULL : VCXO_PULL) : 0)
  const st: Core = {
    cpu,
    time: config.startPhase * toOwn,
    timeCycle: cpu.cycles,
    watchdogStart: config.startPhase * toOwn,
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
    sleepRegister: profile.sleep?.register ?? 0,
    sleepMask: profile.sleep?.mask ?? 0,
    wakeCycles: profile.sleep?.wakeCycles ?? 0,
    sleeping: false,
    nextEvent: Infinity,
    onEvent: () => undefined,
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
  /** OCR1A / OCR1B in force, and a value written while the timer runs in a PWM mode (it takes effect at BOTTOM),
   *  or -1. */
  let ocrA = 0
  let ocrB = 0
  let bufferA = -1
  let bufferB = -1
  let waveA: PinWave | null = null
  let waveB: PinWave | null = null
  const word = (low: number) => data[low] | (data[low + 1] << 8)
  const t1Running = () => timer1 !== undefined && (data[timer1.tccrB] & 0x07) === TIMER_CK
  const t1Mode = () => (timer1 ? (((data[timer1.tccrB] >> 3) & 0x03) << 2) | (data[timer1.tccrA] & 0x03) : 0)
  const t1FastPwm = () => {
    const mode = t1Mode()
    return mode === WGM_FAST_PWM_ICR || mode === WGM_FAST_PWM_OCRA
  }
  /** A mode whose counting (compare and overflow events) is modelled. */
  const t1Counting = () => {
    const mode = t1Mode()
    return mode === WGM_NORMAL || mode === WGM_CTC_OCRA || mode === WGM_FAST_PWM_ICR || mode === WGM_FAST_PWM_OCRA
  }
  const t1Period = () => {
    if (!timer1) return 0x10000
    const mode = t1Mode()
    return mode === WGM_FAST_PWM_ICR ? word(timer1.icr) + 1 : mode === WGM_FAST_PWM_OCRA || mode === WGM_CTC_OCRA ? ocrA + 1 : 0x10000
  }
  const t1Count = (cycle: number) => {
    if (!t1Running()) return t1Stopped
    const period = t1Period()
    return (((cycle - t1Origin) % period) + period) % period
  }
  const updateWaves = () => {
    waveA = null
    waveB = null
    if (!timer1 || !t1Running() || !t1FastPwm()) return
    const mode = t1Mode()
    const period = t1Period()
    const control = data[timer1.tccrA]
    // Fast PWM, COM1x = 10: high from BOTTOM up to the compare match (OCR1x + 1 cycles); 11: the inverse.
    const wave = (com: number, ocr: number): PinWave | null =>
      com >= 2 ? { origin: t1Origin, period, high: Math.min(ocr + 1, period), inverted: com === 3 } : null
    waveA = mode === WGM_FAST_PWM_ICR ? wave((control >> 6) & 0x03, ocrA) : null
    waveB = wave((control >> 4) & 0x03, ocrB)
  }
  // Timer1 interrupts (profiles that model them).
  const t1Interrupts = timer1?.interrupts
  const t1Interrupt = (pick: (interrupts: NonNullable<typeof t1Interrupts>) => TimerInterrupt) =>
    t1Interrupts ? timerInterrupt(pick(t1Interrupts), t1Interrupts.tifr, t1Interrupts.timsk) : null
  const t1CompareA = t1Interrupt((interrupts) => interrupts.compareA)
  const t1CompareB = t1Interrupt((interrupts) => interrupts.compareB)
  const t1Overflow = t1Interrupt((interrupts) => interrupts.overflow)
  const enabled = (interrupt: InterruptConfig | null): interrupt is InterruptConfig =>
    interrupt !== null && (data[interrupt.enableRegister] & interrupt.enableMask) !== 0

  // --- Board output (board driver) -----------------------------------------------------------------------------
  const boardDriver = boardDriverNamed(wiring.boardDriver)
  if (!boardDriver) throw new Error(`No board driver ${wiring.boardDriver}`)
  /** CPU cycle the output is being taken at (`BoardMcu.cycle`). */
  let outputCycle = 0
  const pinWave = (pin: string) => (timer1 && pin === timer1.outputA ? waveA : timer1 && pin === timer1.outputB ? waveB : null)
  const mcu: BoardMcu = {
    resolve: (bit) => resolve(bit ?? null),
    ports,
    ddr: (index) => data[portDefs[index].ddr],
    wave: pinWave,
    cycle: () => outputCycle,
  }
  const output = boardDriver.create(wiring, mcu)
  const outputState = createOutputState()
  const watchedPorts = output.watchedPorts
  const edgePins = output.edgePins ?? []

  /** Output switches on the source time axis (history), and those not yet handed to the boards downstream. */
  const events = new EventLog()
  let outCycles: number[] = []
  let outCodes: number[] = []
  let outLevels: number[] = []
  /** A board downstream reads the switches (otherwise they are not collected). */
  let feeds = config.feeds ?? true
  /** Source time of the last output recorded (a timer edge found after an instruction never goes before it). */
  let lastRecord = -Infinity
  /** The last plain output recorded (code, level), or -1 after a level pair / wave. */
  let lastCode = -1
  let lastLevel = 0
  /** Record the output: at a port write (after `writeDelayCycles`), or at CPU cycle `edge` (a timer pin edge). */
  const record = (edge?: number) => {
    outputCycle = edge ?? st.timeCycle + output.writeDelayCycles
    output.output(outputState)
    const { code, level } = outputState
    // A plain output that does not change (a write to other pins of a watched port) is not recorded again.
    if (code === lastCode && level === lastLevel && !isPeriodicOutput(code)) return
    lastCode = isPeriodicOutput(code) ? -1 : code
    lastLevel = level
    let time = edge !== undefined ? st.time + (edge - st.timeCycle) * st.clockScale
      : output.writeDelayCycles === 0 ? st.time : st.time + output.writeDelayCycles * st.clockScale
    if (time < lastRecord) time = lastRecord
    lastRecord = time
    if (code === OUTPUT.levelPair) {
      const { level2, duty } = outputState
      // Period and its start on the source time axis (`origin` is a CPU cycle; this instruction started at st.time).
      events.push(time, code, level, level2, outputState.period * st.clockScale, duty, st.time + (outputState.origin - cpu.cycles) * st.clockScale)
      if (feeds) {
        outCycles.push(time)
        outCodes.push(OUTPUT.levelDac)
        outLevels.push(level * duty + level2 * (1 - duty))
      }
    } else if (code === OUTPUT.levelWave) {
      const origin = st.time + (outputState.origin - st.timeCycle) * st.clockScale
      events.pushWave(time, level, outputState.period * st.clockScale, origin, outputState.slots, outputState.wave)
      if (feeds) {
        outCycles.push(time)
        outCodes.push(OUTPUT.levelDac)
        outLevels.push(level)
      }
    } else {
      events.push(time, code, level)
      if (feeds) {
        outCycles.push(time)
        outCodes.push(code)
        outLevels.push(level)
      }
    }
  }

  /** Timer1 events are handled up to this CPU cycle. */
  let t1Done = 0
  /** The overflow interrupt is enabled and raised as the count gets back to 0 (TOP in fast PWM, MAX in normal mode). */
  const t1OverflowAt0 = () => enabled(t1Overflow) && t1Mode() !== WGM_CTC_OCRA
  /** First cycle after `cycle` at which the counter is at `count`. */
  const nextAt = (cycle: number, count: number, period: number) =>
    t1Origin + count + (Math.floor((cycle - t1Origin - count) / period) + 1) * period
  /** The next Timer1 event after `t1Done` (the modes modelled): BOTTOM with a buffered compare value or the overflow
   *  interrupt enabled (not in CTC: TOV1 is set at MAX), the enabled compare interrupts, the edges of the pins the
   *  board output follows. */
  const scheduleTimer1 = () => {
    st.nextEvent = Infinity
    if (!timer1 || !t1Running() || !t1Counting()) return
    const period = t1Period()
    let next = Infinity
    if (bufferA >= 0 || bufferB >= 0 || t1OverflowAt0()) next = nextAt(t1Done, 0, period)
    if (enabled(t1CompareA)) next = Math.min(next, nextAt(t1Done, (ocrA + 1) % period, period))
    if (enabled(t1CompareB)) next = Math.min(next, nextAt(t1Done, (ocrB + 1) % period, period))
    if (output.active) {
      for (const pin of edgePins) {
        const wave = pinWave(pin)
        if (wave) next = Math.min(next, nextAt(t1Done, 0, period), nextAt(t1Done, wave.high % period, period))
      }
    }
    st.nextEvent = next
  }
  /** Timer1 events up to the current cycle, in order: interrupt flags, buffered compare values, pin edges. */
  st.onEvent = () => {
    while (st.nextEvent <= cpu.cycles) {
      const at = st.nextEvent
      t1Done = at
      let edge = false
      if (t1Count(at) === 0) {
        // BOTTOM: buffered compare values take effect (OCR1A as TOP changes the period from here).
        if (bufferA >= 0 || bufferB >= 0) {
          if (bufferA >= 0) ocrA = bufferA
          if (bufferB >= 0) ocrB = bufferB
          bufferA = -1
          bufferB = -1
          t1Origin = at
          updateWaves()
          edge = output.watchesTimers
        }
        if (t1OverflowAt0()) cpu.setInterruptFlag(t1Overflow as InterruptConfig)
      }
      const period = t1Period()
      const count = t1Count(at)
      if (enabled(t1CompareA) && count === (ocrA + 1) % period) cpu.setInterruptFlag(t1CompareA)
      if (enabled(t1CompareB) && count === (ocrB + 1) % period) cpu.setInterruptFlag(t1CompareB)
      for (const pin of edgePins) {
        const wave = pinWave(pin)
        if (wave && (count === 0 || count === wave.high % period)) edge = true
      }
      if (edge && output.active) record(at)
      scheduleTimer1()
    }
  }
  const timerChanged = () => {
    // Out of the PWM modes (or stopped), a buffered compare value is taken at once.
    if ((bufferA >= 0 || bufferB >= 0) && !(t1Running() && t1FastPwm())) {
      if (bufferA >= 0) ocrA = bufferA
      if (bufferB >= 0) ocrB = bufferB
      bufferA = -1
      bufferB = -1
    }
    updateWaves()
    if (output.active && output.watchesTimers) record()
    t1Done = cpu.cycles
    scheduleTimer1()
  }

  // Audio driver controls (one bit each), recorded when they change.
  const audioEvents: { cycle: number; value: number }[] = []
  let audioValue = -1

  // Timer2 OC2B as a sound control (a square wave): only where the audio driver reads that pin. That pin is then the
  // sound output only: PORT writes to it (video data on a shared port, at MHz rates) are not sound.
  const timer2 = profile.timer2
  const oc2b = timer2 ? resolve(parsePortPin(timer2.outputB)) : null
  const oc2bControl = oc2b ? audioControls.findIndex((bit) => bit && bit.index === oc2b.index && bit.mask === oc2b.mask) : -1
  const t2Prescalers = [0, 1, 8, 32, 64, 128, 256, 1024]
  /** CTC counter: it was at 0 at CPU cycle `t2Origin`; toggles are recorded up to CPU cycle `t2Done`. */
  let t2Origin = 0
  let t2Done = 0
  let t2Level = false
  const t2Prescale = () => (timer2 ? t2Prescalers[data[timer2.tccrB] & 0x07] : 0)
  const t2Toggling = () => timer2 !== undefined && (data[timer2.tccrA] & 0x33) === 0x12 && (data[timer2.tccrB] & 0x08) === 0 && t2Prescale() > 0
  const t2Driven = () => oc2b !== null && (data[portDefs[oc2b.index].ddr] & oc2b.mask) !== 0
  const audioWord = () => {
    let value = 0
    for (let index = 0; index < audioControls.length; index++) {
      const high = index !== oc2bControl ? bitHigh(audioControls[index]) : t2Driven() && t2Toggling() && t2Level
      if (high) value |= 1 << index
    }
    return value
  }
  const recordAudio = (cycle = st.time) => {
    const value = audioWord()
    if (value === audioValue) return
    audioValue = value
    audioEvents.push({ cycle, value })
  }
  /** Record the OC2B toggles up to CPU cycle `upTo` (a period under 64 cycles is not sound: no events). */
  const flushTimer2 = (upTo: number) => {
    if (oc2bControl < 0 || !timer2 || upTo <= t2Done) return
    if (t2Toggling()) {
      const top = data[timer2.ocrA]
      const compare = data[timer2.ocrB]
      const step = t2Prescale()
      const period = (top + 1) * step
      if (compare <= top && period >= 64) {
        let toggle = t2Origin + compare * step + Math.max(0, Math.floor((t2Done - t2Origin - compare * step) / period) + 1) * period
        for (; toggle <= upTo; toggle += period) {
          t2Level = !t2Level
          recordAudio(st.time + (toggle - st.timeCycle) * st.clockScale)
        }
      }
    }
    t2Done = upTo
  }
  /** Timer2 registers change: toggles so far are recorded, then the counter carries on under the new settings. */
  const timer2Changed = (apply: () => void) => {
    flushTimer2(st.timeCycle)
    const step = t2Prescale()
    const count = t2Toggling() ? Math.floor((st.timeCycle - t2Origin) / step) % (data[timer2!.ocrA] + 1) : 0
    apply()
    const next = t2Prescale()
    t2Origin = st.timeCycle - count * next
    t2Done = st.timeCycle
    if (!t2Toggling()) t2Level = false
    recordAudio()
  }

  /** A port write; `changed`: the bits it changed (the output is taken only when a watched one did). */
  const onPortWrite = (index: number, changed: number) => {
    st.portWrites++
    if (output.active && (watchedPorts[index] & changed) !== 0) record()
    if (vcxo && vcxo.index === index) st.clockScale = baseScale * (1 + clockError())
    if (hasAudio && audioPorts[index]) recordAudio()
  }

  // Video input: the source through the upstream boards' output stages, replayed up to this board's time. Only composite
  // standards model it: with other standards the board has no video-derived inputs.
  const composite = driver.composite
  const input = new VideoInput(config.inputStages)
  const inputVoltage = () => {
    input.advance(st.time)
    return composite ? composite.inputVoltageAtCycle(source, st.time, input.stageCodes, input.stageLevels, input.count) : 0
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

  // Buttons (keymap driver): the firmware's keymap ports, pressed by the virtual joystick controls held down.
  const keymapDriver = keymapDriverNamed(wiring.keymapDriver)
  const buttons = portDefs.map(() => [] as { mask: number; control: number }[])
  if (keymapDriver) {
    for (const { port, bit, control } of config.keymap ?? []) {
      const resolved = resolve({ port, bit })
      if (resolved) buttons[resolved.index].push({ mask: resolved.mask, control: 1 << control })
    }
  }
  let controls = 0

  const reset = () => {
    data.fill(0, 0x20, profile.ioEnd)
    cpu.reset()
    updateTimer0()
    ports.fill(0)
    t1Origin = 0
    t1Stopped = 0
    t1Temp = 0
    ocrA = 0
    ocrB = 0
    bufferA = -1
    bufferB = -1
    updateWaves()
    st.sleeping = false
    st.timeCycle = cpu.cycles
    t1Done = cpu.cycles
    scheduleTimer1()
    st.clockScale = baseScale * (1 + clockError())
    st.watchdogLimit = Infinity
    // Every port is written low.
    st.portWrites += ports.length
    if (output.active) record()
    t2Origin = t2Done = cpu.cycles
    t2Level = false
    if (hasAudio) recordAudio()
    st.stackDepth = 0
    st.watchdogStart = st.time
  }

  // --- I/O hooks ---------------------------------------------------------------------------------------------
  const watchedDdrs = output.watchedDdrs
  portDefs.forEach((port, index) => {
    cpu.writeHooks[port.port] = (value) => {
      const changed = ports[index] ^ value
      ports[index] = value & 0xff
      onPortWrite(index, changed)
      return true
    }
    cpu.readHooks[port.port] = () => ports[index]
    // Pin directions, where the board output depends on them (pins switched between driven and hi-Z).
    const ddrMask = watchedDdrs?.[index] ?? 0
    const soundPin = oc2bControl >= 0 && oc2b?.index === index
    if (ddrMask || soundPin) {
      cpu.writeHooks[port.ddr] = (value) => {
        if (soundPin) flushTimer2(st.timeCycle)
        const changed = data[port.ddr] ^ value
        data[port.ddr] = value & 0xff
        st.portWrites++
        if (output.active && (changed & ddrMask) !== 0) record()
        if (soundPin && (changed & oc2b!.mask) !== 0) recordAudio()
        return true
      }
    }
    const inputs = digitalInputs[index]
    const pressable = buttons[index]
    if (inputs.length > 0 || pressable.length > 0) {
      const inputMask = inputs.reduce((mask, input) => mask | input.mask, 0)
      const buttonMask = pressable.reduce((mask, button) => mask | button.mask, 0)
      cpu.readHooks[port.pin] = () => {
        let value = cpu.data[port.pin] & ~inputMask & ~buttonMask
        if (inputs.length > 0) {
          const voltage = inputVoltage()
          for (const input of inputs) if (input.slicer(voltage)) value |= input.mask
        }
        if (keymapDriver) {
          // A driven pin reads its latch; an input reads the button through the keymap driver.
          const ddr = data[port.ddr]
          for (const button of pressable) {
            const high = (ddr & button.mask) !== 0 ? (ports[index] & button.mask) !== 0
              : keymapDriver.pinLevel((controls & button.control) !== 0, (ports[index] & button.mask) !== 0)
            if (high) value |= button.mask
          }
        }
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
  // Timer interrupt mask and flag registers (one may hold several timers' bits).
  const timerInterrupts = [timer0Overflow, timer0Compare, t1CompareA, t1CompareB, t1Overflow].filter((interrupt) => interrupt !== null)
  for (const register of new Set(timerInterrupts.map((interrupt) => interrupt.enableRegister))) {
    cpu.writeHooks[register] = (value) => {
      data[register] = value
      for (const interrupt of timerInterrupts) if (interrupt.enableRegister === register) cpu.updateInterruptEnable(interrupt, value)
      scheduleTimer1()
      return true
    }
  }
  // Writing 1 to a TIFR bit clears it.
  for (const register of new Set(timerInterrupts.map((interrupt) => interrupt.flagRegister))) {
    cpu.writeHooks[register] = (value) => {
      for (const interrupt of timerInterrupts) if (interrupt.flagRegister === register) cpu.clearInterruptByFlag(interrupt, value)
      return true
    }
  }
  if (timer1) {
    // 16-bit registers: the high byte goes to TEMP, the low byte write stores both.
    for (const low of [timer1.tcnt, timer1.icr, timer1.ocrA, timer1.ocrB]) cpu.writeHooks[low + 1] = (value) => { t1Temp = value; return true }
    // ICR1 (TOP in mode 14) takes effect at once; the count goes on from where it is.
    cpu.writeHooks[timer1.icr] = (value) => {
      const count = t1Count(cpu.cycles)
      data[timer1.icr] = value
      data[timer1.icr + 1] = t1Temp
      if (t1Running()) t1Origin = cpu.cycles - count
      timerChanged()
      return true
    }
    // OCR1A / OCR1B: double buffered while the timer runs in a PWM mode (taken at BOTTOM), else at once (OCR1A as the
    // CTC TOP: the count goes on from where it is).
    for (const [low, first] of [[timer1.ocrA, true], [timer1.ocrB, false]] as const) {
      cpu.writeHooks[low] = (value) => {
        const count = t1Count(cpu.cycles)
        data[low] = value
        data[low + 1] = t1Temp
        const compare = word(low)
        const buffered = t1Running() && t1FastPwm()
        if (first) {
          bufferA = buffered ? compare : -1
          if (!buffered) ocrA = compare
          if (!buffered && t1Running() && t1Mode() === WGM_CTC_OCRA) t1Origin = cpu.cycles - count
        } else {
          bufferB = buffered ? compare : -1
          if (!buffered) ocrB = compare
        }
        timerChanged()
        return true
      }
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
  if (timer2 && oc2bControl >= 0) {
    for (const register of [timer2.tccrA, timer2.tccrB, timer2.ocrA, timer2.ocrB]) {
      cpu.writeHooks[register] = (value) => { timer2Changed(() => { data[register] = value }); return true }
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
    time: () => st.time / toOwn,
    setSource(next) { source = next },
    run(labUntil, labLength) {
      const until = labUntil * toOwn
      const length = labLength * toOwn
      // Time spent paused is skipped (the chip was frozen, the watchdog too).
      const pausedFor = until - length - st.time
      if (pausedFor > 0) {
        st.time += pausedFor
        st.watchdogStart += pausedFor
      }
      while (st.time < until) stepInstruction(st)
      flushTimer2(cpu.cycles)
    },
    feedInput(stage, writes) { input.feed(stage, writes, toOwn) },
    setInputStages(stages, feedsNow) {
      input.rewire(stages)
      if (feedsNow === undefined || feedsNow === feeds) return
      feeds = feedsNow
      outCycles = []
      outCodes = []
      outLevels = []
    },
    takeWrites() {
      const writes = { cycles: Float64Array.from(outCycles, (cycle) => cycle / toOwn), codes: Uint8Array.from(outCodes), levels: Float32Array.from(outLevels) }
      outCycles = []
      outCodes = []
      outLevels = []
      return writes
    },
    snapshot(labAt = st.time / toOwn, frozen = false, withStatus = true) {
      const at = labAt * toOwn
      let latched: OutputTimeline | null = null
      if (frozen) {
        // A paused board holds its output: a level pair or wave is shown as its mean level (the chip, timer included,
        // is frozen).
        outputCycle = cpu.cycles
        output.output(outputState)
        const code = output.active ? outputState.code : OUTPUT.open
        const pair = code === OUTPUT.levelPair
        const level = pair ? outputState.level * outputState.duty + outputState.level2 * (1 - outputState.duty)
          : code === OUTPUT.levelDac || code === OUTPUT.levelWave ? outputState.level : 0
        latched = { at: Float64Array.of(0), codes: Uint8Array.of(isPeriodicOutput(code) ? OUTPUT.levelDac : code), levels: Float32Array.of(level) }
      }
      /** The frame ending at `at` on `target`'s time axis (the board's own standard, or another one of the lab's). */
      const frameTimeline = (target: VideoStandardDriver): OutputTimeline => {
        const scale = target.cyclesPerSecond / driver.cyclesPerSecond
        const frame = target.frameCycles
        const timeline = latched ? { ...latched, at: latched.at.slice() }
          : scale === 1 ? events.timeline(at, frame) : scaleTimeline(events.timeline(at, frame / scale), scale)
        if (boardDriver.generator) {
          timeline.generator = true
          // The clock grid at the frame's end (`at`, a step the board may have run past): taken at the board's own time
          // instead, a frame wrap between the two put it a fraction of a cycle off the frame's cycles (the frame is not
          // a whole number of them), and the exact receiver sampled the colours off their cycles (the hues shifted from
          // one snapshot to the next).
          const gridAt = st.time - Math.floor((st.time - at) / st.clockScale) * st.clockScale
          timeline.clock = { period: st.clockScale * scale, origin: ((gridAt * scale % frame) + frame) % frame }
          timeline.seam = ((at * scale % frame) + frame) % frame
        }
        return timeline
      }
      const timeline = frameTimeline(driver)
      const views = viewDrivers.length ? Object.fromEntries(viewDrivers.map(([name, view]) => [name, frameTimeline(view)])) : undefined
      let audio: AudioControlTimeline | null = null
      if (hasAudio) {
        const { events: changes, before } = lastFrameEvents(audioEvents, at, AUDIO_HISTORY_FRAMES * driver.frameCycles)
        const held = before ? [before, ...changes] : changes
        audio = { at: Float64Array.from(held, (change) => change.cycle / toOwn), values: Uint8Array.from(held, (change) => change.value) }
      }
      return {
        time: labAt,
        timeline,
        ...(views ? { views } : {}),
        writes: st.portWrites,
        cycles: cpu.cycles,
        valid: timeline.codes.some(isConnectedOutput),
        status: withStatus ? status() : null,
        audio,
      }
    },
    trim() {
      const from = st.time - EVENT_HISTORY_FRAMES * driver.frameCycles
      // Keep the output in force at the start of the kept history (an output that has not changed for that long).
      events.dropBefore(from, 1)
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
    setControls(next) { controls = next },
  }
}
