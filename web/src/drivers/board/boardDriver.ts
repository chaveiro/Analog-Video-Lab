import type { SignalSupport } from '../../core/signals'
import type { BoardWiring, PortBit } from './boardWiring'
import { MAX_WAVE_SLOTS, type OutputCode, type VideoLevels } from './boardOutput'

/**
 * Board driver contract.
 *
 * A board's video circuitry between the MCU and the video driver: board.json `boardDriver` names it. It turns
 * what the MCU drives (port latches, timer output waveforms) into the board's video output at one instant, as a
 * board output code (`OUTPUT` in boardOutput.ts: a 4051 channel's signal, a board DC level, two levels alternated by a
 * timer) that the board runtime (avrBoard.ts) records on the source time axis whenever a watched port or the timers
 * change (output timelines, outputTimeline.ts). The video driver (the standard: PAL) then turns those timelines into
 * voltages, pictures and the inputs of boards downstream. It also makes the board's inputs from the voltage at its
 * video input (comparators, digital inputs), against the standard's levels. Pure code: it runs in the board workers.
 */
export interface BoardDriver {
  readonly name: string
  readonly description: string
  /** Board signals this driver handles (validation and the UI). */
  readonly signals: Readonly<Record<string, SignalSupport>>
  /** The board makes its whole composite itself: its output never depends on its video input. */
  readonly generator: boolean
  /** Its signals' pins need their series resistor in board.json (`ohms`, see resistorSum.ts). */
  readonly seriesResistors?: boolean
  create(wiring: BoardWiring, mcu: BoardMcu): BoardOutput
  /** The MCU's analog comparator on board signals `plus` / `minus` (e.g. a sync slicer); null if not modelled. */
  comparator?(plus: string, minus: string, levels: VideoLevels): InputSlicer | null
  /** A digital board input on a port pin (e.g. an LM393 comparator output); null if not modelled. */
  digitalInput?(signal: string, levels: VideoLevels): InputSlicer | null
}

/** A board input derived from the voltage at the board's video input (true = high). */
export type InputSlicer = (voltage: number) => boolean

/** A timer output on a pin, in CPU cycles: high while (cycle - origin) mod period < high, or the other way round
 *  when `inverted`. */
export type PinWave = { origin: number; period: number; high: number; inverted: boolean }

/** What a board driver sees of the MCU. */
export type BoardMcu = {
  /** Port index and bit mask of a wired port bit; null when the MCU has no such pin. */
  resolve(bit: PortBit | null | undefined): { index: number; mask: number } | null
  /** PORTx latches, by port index. */
  readonly ports: Uint8Array
  /** DDRx (pin directions: 1 = driven), by port index. */
  ddr(index: number): number
  /** Timer waveform driving a pin ('PB1'), or null when the pin follows its PORTx bit. */
  wave(pin: string): PinWave | null
  /** CPU cycle the output is being taken at (a port write's, after `writeDelayCycles`; a timer pin edge's). */
  cycle(): number
}

/**
 * The board output at one instant, filled in place: output code and level (volts, `levelDac` / `levelPair`; for
 * `levelWave` its mean); for `levelPair` the second level, the period and the fraction of it at `level`, and a cycle
 * where a period starts; for `levelWave` the period, its start, the slot count and one level per slot (`wave`).
 * Periods and starts are CPU cycles: the board runtime puts them on the source time axis.
 */
export type BoardOutputState = { code: OutputCode; level: number; level2: number; period: number; duty: number; origin: number; slots: number; wave: Float32Array }

export interface BoardOutput {
  /** The board has an output at all (e.g. its mux select lines are wired); without one nothing is recorded. */
  readonly active: boolean
  /** Per port index: the bits whose change may change the output (a write leaving them as they were is not
   *  recorded). */
  readonly watchedPorts: Uint8Array
  /** Per port index: the DDR bits whose change may change the output (pins switched between driven and hi-Z). */
  readonly watchedDdrs?: Uint8Array
  /** The output follows timer waveforms: timer configuration writes may change it. */
  readonly watchesTimers: boolean
  /** Timer output pins (e.g. 'PD5') whose every edge changes the output: recorded at each edge (slow waveforms,
   *  such as a PWM sync; a fast one is better laid out as `levelPair` / `levelWave`). */
  readonly edgePins?: readonly string[]
  /** CPU cycles from the start of a port-writing OUT to the change at the output (0: the write's start, as the
   *  4051 boards record it; their downstream inputs add the mux settling). */
  readonly writeDelayCycles: number
  output(out: BoardOutputState): void
  /** Mux channel (X0..X7) the select lines pick, or null on a board without a mux (CPU stats). */
  channel(): number | null
}

export const createOutputState = (): BoardOutputState => ({ code: 0, level: 0, level2: 0, period: 0, duty: 0, origin: 0, slots: 0, wave: new Float32Array(MAX_WAVE_SLOTS) })
