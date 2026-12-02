import { CPU, avrInstruction } from 'avr8js'
import { parseIntelHex } from './ihex'
import { mcuProfile, parsePortPin, type McuProfile } from './mcu'
import { MUX, isConnectedMux, muxTimeline, type MuxCode, type MuxEvent, type MuxTimeline, type VideoStandardDriver } from '../video-driver/videoDriver'
import type { BoardWiring, PortBit } from '../lab/wiring'
import type { AudioControlTimeline } from '../audio-driver/audioDriver'

/**
 * One emulated board: an AVR core (avr8js plus the timing quirks of its MCU profile) running one firmware
 * program, wired as its board.json says. The core only knows MCU ports; the wiring turns port bits into board
 * signals (mux select, VCXO pull, audio controls) and the video driver feeds the board inputs (comparator,
 * digital inputs) from the composite at the board's video input: the source, through the mux stages of the
 * boards upstream (`inputStages`, fed with `feedInput`).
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

/** Mux switches and their source times: what a board downstream receives at its video input. */
export type MuxWrites = { cycles: Float64Array; codes: Uint8Array; levels: Float32Array }

/** One board's part of a snapshot, taken at source time `time`. */
export type BoardSnapshot = {
  time: number
  /** Mux timeline of the frame ending at `time`. */
  timeline: MuxTimeline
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
  feedInput(stage: number, writes: MuxWrites): void
  /** This board's mux switches since the last call, for the boards downstream. */
  takeWrites(): MuxWrites
  /**
   * State for the UI with the mux timeline of the frame ending at `at` (default: now). A `frozen` (paused)
   * board holds its latched mux input, so its timeline is that input over the whole frame.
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
/** TIFR/TIMSK bit 1: Timer0 overflow. */
const TOV0 = 0x02
/** TCCR0 CS02..CS00 = 001: Timer0 counts every CPU clock. */
const TIMER0_CS_MASK = 0x07
const TIMER0_CK = 0x01
/** The mux output follows a port write once the OUT instruction has completed. */
const MUX_SETTLE_CYCLES = 1
/** SEI and RETI: the AVR executes one more instruction before servicing an interrupt. */
const OPCODE_SEI = 0x9478
const OPCODE_RETI = 0x9518
/** History kept per board, in frames; snapshots carry one frame, which may end a few steps before the board's
 *  time (boards upstream run ahead of the ones they feed). */
const EVENT_HISTORY_FRAMES = 4

type InterruptConfig = Parameters<CPU['setInterruptFlag']>[0]

/** Program `hex` into a flash array in place (avr8js keeps a byte view on the same buffer). */
function programFlash(flash: Uint16Array, hex: string) {
  const bytes = parseIntelHex(hex).bytes
  const words = new Uint16Array(bytes.length >> 1)
  for (let index = 0; index < words.length; index++) words[index] = bytes[index * 2] | (bytes[index * 2 + 1] << 8)
  flash.fill(ERASED_FLASH_WORD)
  flash.set(words.subarray(0, flash.length))
}

/** Drop the leading entries older than `fromCycle`. */
function dropOld<T extends { cycle: number }>(events: T[], fromCycle: number) {
  let count = 0
  while (count < events.length && events[count].cycle < fromCycle) count++
  if (count > 0) events.splice(0, count)
}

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
  tccr0: number
  tcnt0: number
  hardwareStack: number
  interruptExtraCycles: number
  timer0Overflow: InterruptConfig
  /** Watchdog / power-on reset. */
  reset: () => void
}

/** Advance Timer0 by `elapsed` CPU cycles and raise TOV0 on overflow. */
function advanceTimer(core: Core, elapsed: number) {
  const { cpu } = core
  if ((cpu.data[core.tccr0] & TIMER0_CS_MASK) !== TIMER0_CK) return
  const next = cpu.data[core.tcnt0] + elapsed
  cpu.data[core.tcnt0] = next & 0xff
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
  const select = wiring.mux?.select.map(resolve) ?? []
  const channels = wiring.mux?.channels.map((channel) => ({
    code: channel.code,
    dac: channel.dac ? { bits: channel.dac.bits.map(resolve), volts: channel.dac.volts } : null,
  })) ?? []
  const hasMux = select.length > 0 && select.every((bit) => bit !== null)
  /** Ports whose writes may change the mux output (select lines, DAC bits). */
  const muxPorts = new Uint8Array(portDefs.length)
  for (const bit of select) if (bit) muxPorts[bit.index] = 1
  for (const channel of channels) for (const bit of channel.dac?.bits ?? []) if (bit) muxPorts[bit.index] = 1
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
  const baseScale = driver.cyclesPerSecond / config.clockHz
  const watchdogBase = (profile.watchdogBaseMs * driver.cyclesPerSecond) / 1000
  const timer0Overflow: InterruptConfig = { address: profile.timer0OverflowVector, flagRegister: io.tifr, flagMask: TOV0, enableRegister: io.timsk, enableMask: TOV0 }
  let eeprom = Uint8Array.from(config.eeprom)
  let sourcePixels: Uint8ClampedArray | null = null
  // Profile values used by the hooks.
  const TCCR0 = io.tccr0
  const TCNT0 = io.tcnt0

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
    tccr0: TCCR0,
    tcnt0: TCNT0,
    hardwareStack: profile.hardwareStack,
    interruptExtraCycles: profile.interruptExtraCycles,
    timer0Overflow,
    reset: () => undefined,
  }

  // Mux output: the channel the select lines pick, its signal and (board DC level) volts.
  const muxChannel = () => {
    let channel = 0
    for (let index = 0; index < select.length; index++) if (bitHigh(select[index])) channel |= 1 << index
    return channel
  }
  const muxLevel = (channel: number) => {
    const dac = channels[channel]?.dac
    if (!dac) return 0
    let value = 0
    for (let index = 0; index < dac.bits.length; index++) if (bitHigh(dac.bits[index])) value |= 1 << index
    return dac.volts[value] ?? 0
  }
  const muxCode = (channel: number): MuxCode => channels[channel]?.code ?? MUX.open

  /** Mux switches on the source time axis (history), and those not yet handed to the boards downstream. */
  const events: MuxEvent[] = []
  let outCycles: number[] = []
  let outCodes: number[] = []
  let outLevels: number[] = []
  const recordMux = () => {
    const channel = muxChannel()
    const code = muxCode(channel)
    const level = code === MUX.levelDac ? muxLevel(channel) : 0
    events.push({ cycle: st.time, code, level })
    outCycles.push(st.time)
    outCodes.push(code)
    outLevels.push(level)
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
    if (hasMux && muxPorts[index]) recordMux()
    if (vcxo && vcxo.index === index) st.clockScale = baseScale * (1 + clockError())
    if (hasAudio && audioPorts[index]) recordAudio()
  }

  // Video input: the source through the upstream boards' mux stages, replayed up to this board's time.
  const stages = config.inputStages
  const inCycles: number[][] = Array.from({ length: stages }, () => [])
  const inCodes: number[][] = Array.from({ length: stages }, () => [])
  const inLevels: number[][] = Array.from({ length: stages }, () => [])
  const inIndex = new Int32Array(stages)
  const stageCodes = new Uint8Array(stages).fill(MUX.video)
  const stageLevels = new Float32Array(stages)
  const inputVoltage = () => {
    const time = st.time
    for (let stage = 0; stage < stages; stage++) {
      const cycles = inCycles[stage]
      let index = inIndex[stage]
      while (index < cycles.length && cycles[index] + MUX_SETTLE_CYCLES <= time) {
        stageCodes[stage] = inCodes[stage][index]
        stageLevels[stage] = inLevels[stage][index]
        index++
      }
      inIndex[stage] = index
    }
    return driver.inputVoltageAtCycle(sourcePixels, time, stageCodes, stageLevels, stages)
  }

  // Board inputs from the video driver: the analog comparator and digital input pins.
  const plus = wiring.pins[profile.comparator.plus]
  const minus = wiring.pins[profile.comparator.minus]
  const comparator = plus && minus ? driver.comparator(plus, minus) : null
  const comparatorPins = new Set([profile.comparator.plus, profile.comparator.minus])
  const digitalInputs = portDefs.map(() => [] as { mask: number; slicer: (voltage: number) => boolean }[])
  for (const [pin, signal] of Object.entries(wiring.inputs)) {
    if (comparatorPins.has(pin)) continue
    const bit = resolve(parsePortPin(pin))
    const slicer = driver.digitalInput(signal)
    if (bit && slicer) digitalInputs[bit.index].push({ mask: bit.mask, slicer })
  }

  const reset = () => {
    cpu.data.fill(0, 0x20, io.sreg + 1)
    cpu.reset()
    ports.fill(0)
    st.clockScale = baseScale * (1 + clockError())
    st.watchdogLimit = Infinity
    // Every port is written low.
    st.portWrites += ports.length
    if (hasMux) recordMux()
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
  cpu.writeHooks[io.eear] = (value) => { cpu.data[io.eear] = value & profile.eearMask; return true }
  cpu.writeHooks[io.eecr] = (value) => {
    if (value & EERE) {
      cpu.data[io.eedr] = eeprom[cpu.data[io.eear]] ?? EEPROM_ERASED
      cpu.cycles += profile.eepromReadStallCycles
    }
    return true
  }
  // A TCNT0 write wins over the count of the writing instruction.
  cpu.writeHooks[TCNT0] = (value) => { cpu.data[TCNT0] = value; st.timerWritten = true; return true }
  cpu.writeHooks[io.timsk] = (value) => { cpu.data[io.timsk] = value; cpu.updateInterruptEnable(timer0Overflow, value); return true }
  // Writing 1 to a TIFR bit clears it.
  cpu.writeHooks[io.tifr] = (value) => { cpu.clearInterruptByFlag(timer0Overflow, value); return true }
  cpu.readHooks[io.acsr] = () => (cpu.data[io.acsr] & ~ACO) | (comparator && comparator(inputVoltage()) ? ACO : 0)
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
    timer: cpu.data[TCNT0],
    tifr: cpu.data[io.tifr],
    timsk: cpu.data[io.timsk],
    eear: cpu.data[io.eear],
    eedr: cpu.data[io.eedr],
    stackDepth: st.stackDepth,
    maxStackDepth: st.maxStackDepth,
    stackOverflows: st.stackOverflows,
    watchdogResets: st.watchdogResets,
    clockErrorPpm: clockError() * 1e6,
    muxChannel: hasMux ? muxChannel() : null,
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
    feedInput(stage, { cycles, codes, levels }) {
      if (stage >= stages) return
      for (let index = 0; index < cycles.length; index++) {
        inCycles[stage].push(cycles[index])
        inCodes[stage].push(codes[index])
        inLevels[stage].push(levels[index])
      }
    },
    takeWrites() {
      const writes = { cycles: Float64Array.from(outCycles), codes: Uint8Array.from(outCodes), levels: Float32Array.from(outLevels) }
      outCycles = []
      outCodes = []
      outLevels = []
      return writes
    },
    snapshot(at = st.time, frozen = false, withStatus = true) {
      const frame = lastFrameEvents(events, at, driver.frameCycles).events
      const channel = muxChannel()
      const latched = hasMux ? muxCode(channel) : MUX.open
      let audio: AudioControlTimeline | null = null
      if (hasAudio) {
        const { events: changes, before } = lastFrameEvents(audioEvents, at, driver.frameCycles)
        const held = before ? [before, ...changes] : changes
        audio = { at: Float64Array.from(held, (change) => change.cycle), values: Uint8Array.from(held, (change) => change.value) }
      }
      return {
        time: at,
        timeline: frozen
          ? { at: Float64Array.of(0), codes: Uint8Array.of(latched), levels: Float32Array.of(latched === MUX.levelDac ? muxLevel(channel) : 0) }
          : muxTimeline(frame, driver),
        writes: st.portWrites,
        cycles: cpu.cycles,
        valid: frozen ? isConnectedMux(latched) : frame.some((event) => isConnectedMux(event.code)),
        status: withStatus ? status() : null,
        audio,
      }
    },
    trim() {
      const from = st.time - EVENT_HISTORY_FRAMES * driver.frameCycles
      dropOld(events, from)
      // Keep the audio control in force at the start of the kept history.
      let old = 0
      while (old < audioEvents.length && audioEvents[old].cycle < from) old++
      if (old > 1) audioEvents.splice(0, old - 1)
      for (let stage = 0; stage < stages; stage++) {
        const consumed = inIndex[stage]
        if (consumed === 0) continue
        inCycles[stage].splice(0, consumed)
        inCodes[stage].splice(0, consumed)
        inLevels[stage].splice(0, consumed)
        inIndex[stage] = 0
      }
    },
    setEeprom(bytes) { eeprom = bytes.slice() },
    loadFirmware(hex) {
      programFlash(cpu.progMem, hex)
      reset()
    },
  }
}
