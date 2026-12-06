/**
 * Board signal names (board.json `pins[].signal`, `mux.inputs[].signal`) and who handles them in the lab.
 * Every signal a board uses must be handled by the emulator itself (clock), the board's board driver (outputs, mux,
 * board inputs), its audio driver or its keymap driver (buttons); `validate` in labConfig.ts reports the ones nobody
 * handles.
 */

/** How a signal is used: mux input / select, an input derived from the video, a clock, an observed output, a button. */
export type SignalRole = 'mux input' | 'mux select' | 'comparator' | 'digital input' | 'clock' | 'audio control' | 'output'
  | 'video DAC' | 'DAC select' | 'audio DAC' | 'button'
export type SignalSupport = { role: SignalRole; note: string }

/** Signals the AVR board model itself handles: the crystal and its VCXO pull. */
export const EMULATOR_SIGNALS: Readonly<Record<string, SignalSupport>> = {
  crystalIn: { role: 'clock', note: 'MCU clock (firmware clockHz)' },
  crystalOut: { role: 'clock', note: 'MCU clock (firmware clockHz)' },
  vcxoPull: { role: 'clock', note: 'VCXO pull: high speeds the clock up 40 ppm, low slows it down' },
}
