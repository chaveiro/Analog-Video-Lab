import { CPU, avrInstruction } from 'avr8js'
import { parseIntelHex } from './ihex'
import { MUX, MUX_CODES, MUX_MASK, muxTimeline, type MuxCode, type MuxTimeline, type PortEvent } from '../video-driver/videoDriver'
import { videoDriver } from '../video-driver/videoStandard'

export type { PortEvent }

/**
 * EEPROM bytes the firmware uses: the shared key EEPROM[0..KEYLEN-1] (encoder.asm / decoder.asm
 * KEYLEN = 4), read by `keymix` on every data line. All 0xFF (erased) = standard mode, no key.
 */
export const EEPROM_KEY_BYTES = 4
/** AT90S1200 data EEPROM size. */
export const EEPROM_SIZE = 64
/** Factory state: every EEPROM byte erased to 0xFF (standard mode, no key). */
export const erasedEeprom = (): Uint8Array<ArrayBuffer> => new Uint8Array(EEPROM_SIZE).fill(0xff)
/** Same EEPROM contents (e.g. edited bytes vs. those held by the running AVR). */
export const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index])

export type CoreStatus = {
  pc: number
  opcode: number
  cycles: number
  sreg: number
  sp: number
  registers: number[]
  portB: number
  portD: number
  timer: number
  tifr: number
  timsk: number
  eear: number
  eedr: number
  /** Return addresses on the 3-level hardware stack, deepest reached, and overflows (oldest address lost). */
  stackDepth: number
  maxStackDepth: number
  stackOverflows: number
  watchdogResets: number
  /** Current board clock error from crystal + VCXO pull (PB3), in ppm. */
  clockErrorPpm: number
  /** Key bytes EEPROM[0..EEPROM_KEY_BYTES-1] as loaded in this core. */
  eepromKey: number[]
}

export type AvrRun = {
  /** Encoder 4051 mux timeline (PORTD writes) of the latest frame, as typed arrays. */
  enc: MuxTimeline
  /** Decoder 4051 mux timeline (PORTD writes) of the latest frame, as typed arrays. */
  dec: MuxTimeline
  /** Total port writes since reset. */
  encoderWrites: number
  decoderWrites: number
  cyclesEncoder: number
  cyclesDecoder: number
  validEncoder: boolean
  validDecoder: boolean
  encoderStatus: CoreStatus
  decoderStatus: CoreStatus
  firmwareFps: number
  droppedCycles: number
}

export type FirmwareCore = 'encoder' | 'decoder'
export type CoreRunState = Record<FirmwareCore, boolean>

export type FirmwareRuntime = {
  /** Advance the running cores by `length` CPU cycles; a paused core keeps its state (and PORTD output). */
  step(length: number, sourcePixels?: Uint8ClampedArray | null, running?: CoreRunState): void
  snapshot(): AvrRun
  /** Replace a core's EEPROM contents; the firmware sees them on its next EEPROM read. */
  setEeprom(core: FirmwareCore, eeprom: Uint8Array): void
  /** Program new flash into a core and reset it (EEPROM is kept). */
  loadFirmware(core: FirmwareCore, hex: string): void
}

/** AT90S1200: 1 KB flash = 512 instruction words; erased flash reads 0xFFFF. */
const FLASH_WORDS = 512
const ERASED_FLASH_WORD = 0xffff

/** Program `hex` into a flash array in place (avr8js keeps a byte view on the same buffer). */
function programFlash(flash: Uint16Array, hex: string) {
  flash.fill(ERASED_FLASH_WORD)
  flash.set(intelHexToWords(hex).subarray(0, flash.length))
}

function intelHexToWords(hex: string): Uint16Array {
  const parsed = parseIntelHex(hex)
  const words = new Uint16Array(parsed.bytes.length >> 1)
  for (let i = 0; i < words.length; i++) {
    words[i] = parsed.bytes[i * 2] | (parsed.bytes[i * 2 + 1] << 8)
  }
  return words
}

// AT90S1200 I/O registers as avr8js data addresses (I/O address + 0x20).
const ACSR = 0x28
const PORTD = 0x32
const PORTB = 0x38
const EECR = 0x3c
const EEDR = 0x3d
const EEAR = 0x3e
const TCNT0 = 0x52
const TCCR0 = 0x53
const TIFR = 0x58
const TIMSK = 0x59
const WDTCR = 0x41
const SREG = 0x5f
const IO_START = 0x20

/** PORTB bit 3 (osc0): VCXO pull output. */
const PB3 = 0x08
/** VCXO pull: PB3 high speeds the board clock up by 40 ppm, low slows it down (firmware/v41-encoder+decoder/sim/harness.py `d`). */
const VCXO_PULL = 40e-6
/** Crystal error of each board (firmware/v41-encoder+decoder/sim/harness.py `e0`). */
const CRYSTAL_ERROR: Record<FirmwareCore, number> = { encoder: 0, decoder: 0 }
/** Board phase relative to the source at power-up, in 100 ns CPU cycles (firmware/v41-encoder+decoder/sim/harness.py offs_e / offs_d). */
const START_PHASE_CYCLES: Record<FirmwareCore, number> = { encoder: 123.45, decoder: 7.77 }

/** WDTCR bit 3: watchdog enable; bits 2..0: prescaler. */
const WDE = 0x08
const WDP_MASK = 0x07
/** AT90S1200 watchdog: 16K WDT-oscillator cycles ≈ 15 ms at 5 V (WDP = 000), doubling per WDP step; in 100 ns cycles. */
const WATCHDOG_BASE_TIMEOUT_CYCLES = 150_000
/** AT90S1200 hardware stack: 3 return addresses; a 4th push drops the oldest. */
const HARDWARE_STACK_DEPTH = 3
const OPCODE_RET = 0x9508

/** ACSR bit 5: analog comparator output, 1 when AIN0 (PB0) > AIN1 (PB1). */
const ACO = 0x20
/** EECR bit 0: EEPROM read enable. */
const EERE = 0x01
const EEAR_MASK = 0x3f
const EEPROM_ERASED = 0xff
/** TIFR/TIMSK bit 1: Timer0 overflow. */
const TOV0 = 0x02
/** TCCR0 CS02..CS00 = 001: Timer0 counts every CPU clock. */
const TIMER0_CS_MASK = 0x07
const TIMER0_CK = 0x01
/** AT90S1200 halts the CPU for 4 cycles after an EEPROM read. */
const EEPROM_READ_STALL_CYCLES = 4
/** AT90S1200 interrupt response is 4 cycles; avr8js charges 2. */
const INTERRUPT_EXTRA_CYCLES = 2
/** The 4051 output follows PORTD once the OUT instruction has completed. */
const MUX_SETTLE_CYCLES = 1
/** SEI and RETI: the AVR executes one more instruction before servicing an interrupt. */
const OPCODE_SEI = 0x9478
const OPCODE_RETI = 0x9518
/** Port-write history kept per core, in frames; snapshots carry only one frame, which may end a few steps
 *  before the board's time (the encoder worker runs ahead of the decoder worker). */
const EVENT_HISTORY_FRAMES = 4

type InterruptConfig = Parameters<CPU['setInterruptFlag']>[0]
const TIMER0_OVF: InterruptConfig = { address: 2, flagRegister: TIFR, flagMask: TOV0, enableRegister: TIMSK, enableMask: TOV0 }

type Core = {
  cpu: CPU
  kind: FirmwareCore
  timerWritten: boolean
  /**
   * Source time of this board in 100 ns units: advances with its own clock (crystal error and
   * VCXO pull), starts at the board's phase. Comparator samples and port writes use it.
   */
  time: number
  portB: number
  portD: number
  watchdogStart: number
  stackDepth: number
  maxStackDepth: number
  stackOverflows: number
  watchdogResets: number
  /** 64-byte data EEPROM, read through EEAR/EECR/EEDR. */
  eeprom: Uint8Array
  /** Source time per CPU cycle, `1 + clockError(core)`; updated when PORTB changes. */
  clockScale: number
  /** Watchdog timeout in source time from WDTCR (Infinity when disabled); updated when WDTCR is written. */
  watchdogLimit: number
  /** Watchdog / power-on reset: PC = 0, I/O registers and SREG cleared, ports low. */
  reset(): void
}

function installCore(
  hex: string,
  eeprom: Uint8Array,
  kind: FirmwareCore,
  events: PortEvent[],
  comparator: (core: Core) => boolean,
  onPortD?: (cycle: number, value: number) => void,
): Core {
  const flash = new Uint16Array(FLASH_WORDS)
  programFlash(flash, hex)
  const cpu = new CPU(flash, 512)
  const recordPortD = (value: number) => {
    events.push({ cycle: core.time, port: 'D', value })
    onPortD?.(core.time, value)
  }
  const core: Core = {
    cpu, kind, timerWritten: false, time: START_PHASE_CYCLES[kind], portB: 0, portD: 0,
    watchdogStart: START_PHASE_CYCLES[kind], stackDepth: 0, maxStackDepth: 0, stackOverflows: 0, watchdogResets: 0,
    eeprom: eeprom.slice(), clockScale: 1, watchdogLimit: Infinity,
    reset() {
      cpu.data.fill(0, IO_START, SREG + 1)
      cpu.reset()
      core.portB = 0
      core.portD = 0
      core.clockScale = 1 + clockError(core)
      core.watchdogLimit = Infinity
      recordPortD(0)
      events.push({ cycle: core.time, port: 'B', value: 0 })
      core.stackDepth = 0
      core.watchdogStart = core.time
    },
  }
  core.clockScale = 1 + clockError(core)

  cpu.writeHooks[PORTD] = (value) => { core.portD = value & 0xff; recordPortD(core.portD); return true }
  cpu.writeHooks[PORTB] = (value) => {
    core.portB = value & 0xff
    core.clockScale = 1 + clockError(core)
    events.push({ cycle: core.time, port: 'B', value: core.portB })
    return true
  }
  cpu.writeHooks[WDTCR] = (value) => {
    cpu.data[WDTCR] = value
    core.watchdogLimit = value & WDE ? WATCHDOG_BASE_TIMEOUT_CYCLES * 2 ** (value & WDP_MASK) : Infinity
    return true
  }
  cpu.writeHooks[EEAR] = (value) => { cpu.data[EEAR] = value & EEAR_MASK; return true }
  cpu.writeHooks[EECR] = (value) => {
    if (value & EERE) {
      cpu.data[EEDR] = core.eeprom[cpu.data[EEAR]] ?? EEPROM_ERASED
      cpu.cycles += EEPROM_READ_STALL_CYCLES
    }
    return true
  }
  // A TCNT0 write wins over the count of the writing instruction.
  cpu.writeHooks[TCNT0] = (value) => { cpu.data[TCNT0] = value; core.timerWritten = true; return true }
  cpu.writeHooks[TIMSK] = (value) => { cpu.data[TIMSK] = value; cpu.updateInterruptEnable(TIMER0_OVF, value); return true }
  // Writing 1 to a TIFR bit clears it.
  cpu.writeHooks[TIFR] = (value) => { cpu.clearInterruptByFlag(TIMER0_OVF, value); return true }

  cpu.readHooks[PORTD] = () => core.portD
  cpu.readHooks[PORTB] = () => core.portB
  cpu.readHooks[ACSR] = () => (cpu.data[ACSR] & ~ACO) | (comparator(core) ? ACO : 0)
  cpu.onWatchdogReset = () => { core.watchdogStart = core.time }

  return core
}

/** Advance Timer0 by `elapsed` CPU cycles and raise TOV0 on overflow. */
function advanceTimer(cpu: CPU, elapsed: number) {
  if ((cpu.data[TCCR0] & TIMER0_CS_MASK) !== TIMER0_CK) return
  const next = cpu.data[TCNT0] + elapsed
  cpu.data[TCNT0] = next & 0xff
  if (next > 0xff) cpu.setInterruptFlag(TIMER0_OVF)
}

/** Board clock error now: crystal error plus the VCXO pull selected by PB3. */
const clockError = (core: Core) => CRYSTAL_ERROR[core.kind] + (core.portB & PB3 ? -VCXO_PULL : VCXO_PULL)

function pushReturnAddress(core: Core) {
  core.stackDepth++
  if (core.stackDepth > HARDWARE_STACK_DEPTH) {
    core.stackOverflows++
    core.stackDepth = HARDWARE_STACK_DEPTH
  }
  core.maxStackDepth = Math.max(core.maxStackDepth, core.stackDepth)
}

/** Execute one instruction, then a pending interrupt, with AT90S1200 timing. */
function stepInstruction(core: Core) {
  const { cpu } = core
  const opcode = cpu.progMem[cpu.pc]
  core.timerWritten = false
  const before = cpu.cycles
  avrInstruction(cpu)
  if (!core.timerWritten) advanceTimer(cpu, cpu.cycles - before)

  if ((opcode & 0xf000) === 0xd000) pushReturnAddress(core)
  else if (opcode === OPCODE_RET || opcode === OPCODE_RETI) core.stackDepth = Math.max(0, core.stackDepth - 1)

  // No avr8js clock events are used, so `tick()` only matters when an interrupt is due.
  if (opcode !== OPCODE_SEI && opcode !== OPCODE_RETI && cpu.nextInterrupt >= 0 && cpu.interruptsEnabled) {
    const beforeInterrupt = cpu.cycles
    cpu.tick()
    cpu.cycles += INTERRUPT_EXTRA_CYCLES
    advanceTimer(cpu, cpu.cycles - beforeInterrupt)
    pushReturnAddress(core)
  }

  // A slower clock (positive error) stretches every cycle in source time.
  core.time += (cpu.cycles - before) * core.clockScale

  if (core.time - core.watchdogStart > core.watchdogLimit) {
    core.watchdogResets++
    core.reset()
  }
}

export async function runFirmwareChain(
  encoderHex: string,
  decoderHex: string,
  encoderEeprom: Uint8Array,
  decoderEeprom: Uint8Array,
  cycles = videoDriver.frameCycles,
): Promise<AvrRun> {
  const runtime = createFirmwareRuntime(encoderHex, decoderHex, encoderEeprom, decoderEeprom)
  runtime.step(cycles)
  return runtime.snapshot()
}

function coreStatus(core: Core): CoreStatus {
  const { cpu } = core
  const opcodeAddress = cpu.pc & 0x7ffff
  return {
    pc: cpu.pc,
    opcode: cpu.progMem[opcodeAddress] ?? 0,
    cycles: cpu.cycles,
    sreg: cpu.SREG,
    sp: cpu.SP,
    registers: [...cpu.data.slice(0, 32)],
    portB: core.portB,
    portD: core.portD,
    timer: cpu.data[TCNT0],
    tifr: cpu.data[TIFR],
    timsk: cpu.data[TIMSK],
    eear: cpu.data[EEAR],
    eedr: cpu.data[EEDR],
    stackDepth: core.stackDepth,
    maxStackDepth: core.maxStackDepth,
    stackOverflows: core.stackOverflows,
    watchdogResets: core.watchdogResets,
    clockErrorPpm: clockError(core) * 1e6,
    eepromKey: Array.from({ length: EEPROM_KEY_BYTES }, (_, index) => core.eeprom[index] ?? EEPROM_ERASED),
  }
}

function validPortVideo(events: PortEvent[]): boolean {
  const known = new Set(MUX_CODES)
  return events.some((event) => event.port === 'D' && known.has(event.value & MUX_MASK))
}

/** Drop up to `limit` leading events older than `fromCycle`; returns how many were dropped. */
function dropOldEvents(events: PortEvent[], fromCycle: number, limit = events.length): number {
  let count = 0
  while (count < limit && count < events.length && events[count].cycle < fromCycle) count++
  if (count > 0) events.splice(0, count)
  return count
}

/** Copy of the events in the frame ending at source time `cycles` (later events are left out). */
function lastFrameEvents(events: PortEvent[], cycles: number): PortEvent[] {
  const fromCycle = cycles - videoDriver.frameCycles
  let end = events.length
  while (end > 0 && events[end - 1].cycle > cycles) end--
  let start = end
  while (start > 0 && events[start - 1].cycle >= fromCycle) start--
  return events.slice(start, end)
}

/** PORTD writes (4051 select codes) and their source times: what the decoder's X1 pin 20 receives from the encoder. */
export type MuxWrites = { cycles: Float64Array; codes: Uint8Array }

/** One board's part of a snapshot, taken at source time `time`. */
export type BoardSnapshot = {
  time: number
  /** 4051 mux timeline of the frame ending at `time`. */
  timeline: MuxTimeline
  /** Port writes since reset. */
  writes: number
  cycles: number
  valid: boolean
  status: CoreStatus
}

/**
 * One AT90S1200 board (core, port-write history, comparator input) on the shared source time axis.
 * The encoder board hands its PORTD writes over with `takeWrites`; the decoder board receives them with
 * `feedInput` as its X1 pin 20 input. Boards can run in one thread or in separate workers.
 */
export type Board = {
  readonly kind: FirmwareCore
  /** Source time this board has reached. */
  time(): number
  setSource(pixels: Uint8ClampedArray | null): void
  /** Run until source time `until`; `length` is this step's span (time a paused board missed is skipped). */
  run(until: number, length: number): void
  /** Decoder: append encoder PORTD writes (in time order) to the X1 pin 20 input. */
  feedInput(writes: MuxWrites): void
  /** Encoder: PORTD writes since the last call, for the decoder input. */
  takeWrites(): MuxWrites
  /**
   * State for the UI with the mux timeline of the frame ending at `at` (default: now). A `frozen` (paused)
   * board drives one latched PORTD code, so its timeline is that code over the whole frame.
   */
  snapshot(at?: number, frozen?: boolean): BoardSnapshot
  /** Drop port writes older than the kept history. */
  trim(): void
  setEeprom(eeprom: Uint8Array): void
  /** Program new flash and reset the core (EEPROM is kept). */
  loadFirmware(hex: string): void
}

export function createBoard(kind: FirmwareCore, hex: string, eeprom: Uint8Array): Board {
  const events: PortEvent[] = []
  let dropped = 0
  let sourcePixels: Uint8ClampedArray | null = null

  // Encoder: PORTD writes not handed over yet.
  let outCycles: number[] = []
  let outCodes: number[] = []
  // Decoder: X1 pin 20 carries the encoder 4051 output; replay its PORTD writes up to the board's time.
  const inCycles: number[] = []
  const inCodes: number[] = []
  let inIndex = 0
  let inCode: MuxCode = MUX.video
  const inputAt = (time: number): MuxCode => {
    while (inIndex < inCycles.length && inCycles[inIndex] + MUX_SETTLE_CYCLES <= time) inCode = inCodes[inIndex++]
    return inCode
  }

  // Sync slicer on AIN0/AIN1: ACO = 1 while the composite is above the slice level, 0 during sync.
  const comparator = kind === 'encoder'
    ? (board: Core) => videoDriver.sourceVoltageAtCycle(sourcePixels, board.time) >= videoDriver.syncSliceVoltage
    : (board: Core) => videoDriver.sourceVoltageAtCycle(sourcePixels, board.time, inputAt(board.time)) >= videoDriver.syncSliceVoltage
  const onPortD = kind === 'encoder'
    ? (cycle: number, value: number) => { outCycles.push(cycle); outCodes.push(value & MUX_MASK) }
    : undefined
  const core = installCore(hex, eeprom, kind, events, comparator, onPortD)

  return {
    kind,
    time: () => core.time,
    setSource(pixels) { sourcePixels = pixels },
    run(until, length) {
      // Time spent paused is skipped (the chip was frozen, the watchdog too).
      const pausedFor = until - length - core.time
      if (pausedFor > 0) {
        core.time += pausedFor
        core.watchdogStart += pausedFor
      }
      while (core.time < until) stepInstruction(core)
    },
    feedInput({ cycles, codes }) {
      for (let index = 0; index < cycles.length; index++) {
        inCycles.push(cycles[index])
        inCodes.push(codes[index])
      }
    },
    takeWrites() {
      const writes = { cycles: Float64Array.from(outCycles), codes: Uint8Array.from(outCodes) }
      outCycles = []
      outCodes = []
      return writes
    },
    snapshot(at = core.time, frozen = false) {
      const frame = lastFrameEvents(events, at)
      const latched = core.portD & MUX_MASK
      return {
        time: at,
        timeline: frozen ? { at: Float64Array.of(0), codes: Uint8Array.of(latched) } : muxTimeline(frame, videoDriver),
        writes: dropped + events.length,
        cycles: core.cpu.cycles,
        valid: frozen ? MUX_CODES.includes(latched) : validPortVideo(frame),
        status: coreStatus(core),
      }
    },
    trim() {
      dropped += dropOldEvents(events, core.time - EVENT_HISTORY_FRAMES * videoDriver.frameCycles)
      if (inIndex > 0) {
        inCycles.splice(0, inIndex)
        inCodes.splice(0, inIndex)
        inIndex = 0
      }
    },
    setEeprom(bytes) { core.eeprom = bytes.slice() },
    loadFirmware(flash) {
      programFlash(core.cpu.progMem, flash)
      core.reset()
    },
  }
}

/** UI snapshot from the two boards' parts. */
export function combineSnapshots(encoder: BoardSnapshot, decoder: BoardSnapshot, firmwareFps: number, droppedCycles: number): AvrRun {
  return {
    enc: encoder.timeline,
    dec: decoder.timeline,
    encoderWrites: encoder.writes,
    decoderWrites: decoder.writes,
    cyclesEncoder: encoder.cycles,
    cyclesDecoder: decoder.cycles,
    validEncoder: encoder.valid,
    validDecoder: decoder.valid,
    encoderStatus: encoder.status,
    decoderStatus: decoder.status,
    firmwareFps,
    droppedCycles,
  }
}

/** Both boards in one thread (headless runs and tests); the app runs them in two workers (signalWorker.ts). */
export function createFirmwareRuntime(
  encoderHex: string,
  decoderHex: string,
  encoderEeprom: Uint8Array,
  decoderEeprom: Uint8Array,
): FirmwareRuntime {
  const encoder = createBoard('encoder', encoderHex, encoderEeprom)
  const decoder = createBoard('decoder', decoderHex, decoderEeprom)
  const boards = { encoder, decoder }

  // Both boards share one source time axis (the cable). `sourceTime` advances by exactly `length`
  // per step; each running board executes until its own clock has reached it.
  let sourceTime = 0
  let firmwareWindowStart = performance.now()
  let firmwareWindowCycles = 0
  /** Run state of the last step: a paused board shows its latched mux code. */
  let lastRunning: CoreRunState = { encoder: true, decoder: true }

  return {
    step(length: number, pixels?: Uint8ClampedArray | null, running: CoreRunState = { encoder: true, decoder: true }) {
      if (pixels) {
        encoder.setSource(pixels)
        decoder.setSource(pixels)
      }
      lastRunning = running
      if (!running.encoder && !running.decoder) return
      firmwareWindowCycles += length
      sourceTime += length
      if (running.encoder) encoder.run(sourceTime, length)
      decoder.feedInput(encoder.takeWrites())
      if (running.decoder) decoder.run(sourceTime, length)
      encoder.trim()
      decoder.trim()
    },
    snapshot() {
      const now = performance.now()
      const elapsedSeconds = Math.max(0.001, (now - firmwareWindowStart) / 1000)
      const firmwareFps = firmwareWindowCycles / videoDriver.frameCycles / elapsedSeconds
      firmwareWindowStart = now
      firmwareWindowCycles = 0
      return combineSnapshots(encoder.snapshot(undefined, !lastRunning.encoder), decoder.snapshot(undefined, !lastRunning.decoder), firmwareFps, 0)
    },
    setEeprom(kind: FirmwareCore, eeprom: Uint8Array) {
      boards[kind].setEeprom(eeprom)
    },
    loadFirmware(kind: FirmwareCore, hex: string) {
      boards[kind].loadFirmware(hex)
    },
  }
}
