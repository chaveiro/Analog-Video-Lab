import type { SignalSupport } from '../core/signals'

/**
 * Board signal names (board.json `pins[].signal`, `mux.inputs[].signal`) and who handles them in the lab.
 * Every signal a board uses must be handled by the emulator itself (clock), the board's board driver (outputs, mux,
 * board inputs), its audio driver or its keymap driver (buttons); `validate` in labConfig.ts reports the ones nobody
 * handles. The roles are `core/signals.ts`'s.
 */

/** Signals the AVR board model itself handles: the crystal and its VCXO pull. */
export const EMULATOR_SIGNALS: Readonly<Record<string, SignalSupport>> = {
  crystalIn: { role: 'clock', note: 'MCU clock (firmware clockHz)' },
  crystalOut: { role: 'clock', note: 'MCU clock (firmware clockHz)' },
  vcxoPull: { role: 'clock', note: 'VCXO pull: high speeds the clock up 40 ppm, low slows it down' },
}
