/**
 * Board signal roles: how a board signal (board.json `pins[].signal`, `mux.inputs[].signal`) is used, as each driver
 * family declares the signals it handles (`signals`) and the lab checks a board against them (`lab/labConfig.ts`).
 */

/** How a signal is used: mux input / select, an input derived from the video, a clock, an observed output, a button. */
export type SignalRole = 'mux input' | 'mux select' | 'comparator' | 'digital input' | 'clock' | 'audio control' | 'output'
  | 'video DAC' | 'DAC select' | 'audio DAC' | 'button'
export type SignalSupport = { role: SignalRole; note: string }
