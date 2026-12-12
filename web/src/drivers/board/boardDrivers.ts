import type { BoardDriver } from './boardDriver'
import { dacAvrNtscDriver } from './dacAvrNtsc'
import { dacAvgaDriver } from './dacAvga'
import { dacPhasorDriver } from './dacPhasor'
import { mux4051Driver } from './mux4051'
import { resistorSumDriver } from './resistorSum'

/** Board drivers by the name a board.json gives in `boardDriver`. Register new drivers here. */
export const BOARD_DRIVERS: Readonly<Record<string, BoardDriver>> = {
  'mux-4051': mux4051Driver,
  'dac-phasor': dacPhasorDriver,
  'dac-avr-ntsc': dacAvrNtscDriver,
  'dac-avga': dacAvgaDriver,
  'resistor-sum': resistorSumDriver,
}

export const boardDriverNamed = (name: string): BoardDriver | undefined => BOARD_DRIVERS[name]
