import type { SignalSupport } from '../lab/signals'
import type { BoardWiring, PortBit } from '../lab/wiring'
import type { MuxCode } from '../video-driver/videoDriver'

/**
 * Board driver contract.
 *
 * A board's video output stage, between the MCU and the video driver: board.json `boardDriver` names it. It turns
 * what the MCU drives (port latches, timer output waveforms) into the board's video output at one instant, as a
 * board output code (`MUX`: a 4051 channel's signal, a board DC level, two levels alternated by a timer) that the
 * board runtime (avrBoard.ts) records on the source time axis whenever a watched port or the timers change. The
 * video driver (the standard: PAL) then turns those timelines into voltages, pictures and the comparator inputs
 * of boards downstream. Pure code: it runs in the board workers.
 */
export interface BoardDriver {
  readonly name: string
  readonly description: string
  /** Board signals this driver handles (validation and the UI). */
  readonly signals: Readonly<Record<string, SignalSupport>>
  /** The board makes its whole composite itself: its output never depends on its video input. */
  readonly generator: boolean
  create(wiring: BoardWiring, mcu: BoardMcu): BoardOutput
}

/** A timer output on a pin, in CPU cycles: high while (cycle - origin) mod period < high, or the other way round
 *  when `inverted`. */
export type PinWave = { origin: number; period: number; high: number; inverted: boolean }

/** What a board driver sees of the MCU. */
export type BoardMcu = {
  /** Port index and bit mask of a wired port bit; null when the MCU has no such pin. */
  resolve(bit: PortBit | null | undefined): { index: number; mask: number } | null
  /** PORTx latches, by port index. */
  readonly ports: Uint8Array
  /** Timer waveform driving a pin ('PB1'), or null when the pin follows its PORTx bit. */
  wave(pin: string): PinWave | null
}

/**
 * The board output at one instant, filled in place: output code and level (volts, `levelDac` / `levelPair`); for
 * `levelPair` the second level, the period and the fraction of it at `level`, and a cycle where a period starts
 * (CPU cycles: the board runtime puts period and origin on the source time axis).
 */
export type BoardOutputState = { code: MuxCode; level: number; level2: number; period: number; duty: number; origin: number }

export interface BoardOutput {
  /** The board has an output at all (e.g. its mux select lines are wired); without one nothing is recorded. */
  readonly active: boolean
  /** Per port index: 1 when a write to it may change the output. */
  readonly watchedPorts: Uint8Array
  /** The output follows timer waveforms: timer configuration writes may change it. */
  readonly watchesTimers: boolean
  /** CPU cycles from the start of a port-writing OUT to the change at the output (0: the write's start, as the
   *  4051 boards record it; their downstream inputs add the mux settling). */
  readonly writeDelayCycles: number
  output(out: BoardOutputState): void
  /** Mux channel (X0..X7) the select lines pick, or null on a board without a mux (CPU stats). */
  channel(): number | null
}

export const createOutputState = (): BoardOutputState => ({ code: 0, level: 0, level2: 0, period: 0, duty: 0, origin: 0 })
