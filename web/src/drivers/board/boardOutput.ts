/**
 * Board output vocabulary: what a board's video output carries at one instant. Board drivers report it, the board
 * runtime records it on the source time axis (output timelines, `outputTimeline.ts`) and the video driver turns it into
 * voltages and pictures. It does not depend on the video standard: the standard only gives the levels a stage uses
 * (`StageLevels`).
 */

/** Output codes. The first six are 4051 inputs a board.json can wire (`mux4051.ts` maps their names). */
export const OUTPUT = {
  /** The board's video input, passed through. */
  video: 0,
  /** The standard's black level. */
  black: 1,
  /** The inverting path, for the colour burst. */
  invertedBurst: 2,
  /** The inverting path: the input mirrored, black ↔ peak white. */
  invertedVideo: 3,
  /** The standard's sync tip level. */
  sync: 4,
  /** A DC level set by the board (e.g. V5 / V6 X3, a 2-bit resistor DAC); its volts travel with the timeline. */
  levelDac: 5,
  /** An unconnected 4051 channel: modelled as passing the input through. */
  open: 6,
  /**
   * Two board DAC levels alternated by a timer output (board driver `dac-phasor`: Timer1 OC1A / OC1B pick the PORTD
   * high or low nibble DAC every 2 cycles): the timeline's `pair` holds the second level, the period, the fraction of
   * it the first level lasts and where a period starts.
   */
  levelPair: 7,
  /**
   * A periodic step wave of board levels: `slots` equal steps per period from a period start, one level each (board
   * driver `dac-avr-ntsc`: the four subcarrier phases of a ring counter clocked at 4 × fsc, gated into a resistor
   * network): the timeline's `wave` holds the levels, the slot count, the period and where a period starts.
   */
  levelWave: 8,
  /** AVGA RGB stream; the low two code bits carry the two raw sync pin states. */
  avgaRgb: 16,
} as const
export type OutputCode = number

/** Whether an output code carries packed RGB and sync states for the AVGA monitor. */
export const isAvgaRgbOutput = (code: OutputCode) => (code & 0xf0) === OUTPUT.avgaRgb

/** Most steps a `levelWave` period has. */
export const MAX_WAVE_SLOTS = 8
/** A board output that alternates levels on its own period (`levelPair`, `levelWave`): boards downstream and paused
 *  screens see its mean (a DC level). */
export const isPeriodicOutput = (code: OutputCode) => code === OUTPUT.levelPair || code === OUTPUT.levelWave

/** A switch to a connected input: what makes a board output valid video. */
export const isConnectedOutput = (code: OutputCode) => code !== OUTPUT.open

/**
 * Levels of the video standard (volts) that board circuits refer to: the 4051's fixed sync and black inputs, the
 * inverting path's mirror (black ↔ peak white) and the board inputs' thresholds (the sync slice level).
 */
export type VideoLevels = {
  readonly syncTip: number
  readonly blanking: number
  readonly black: number
  readonly peakWhite: number
  /** Sync slicer level: midway between sync tip and blanking. */
  readonly syncSlice: number
}
/** The levels a board stage uses. */
export type StageLevels = Pick<VideoLevels, 'syncTip' | 'black' | 'peakWhite'>

/** A stage that mirrors its input (the inverting path). */
export const isInvertingOutput = (code: OutputCode) => code === OUTPUT.invertedVideo || code === OUTPUT.invertedBurst
/** A stage whose output does not depend on its input: sync, black or a board DC level. */
export const isFixedOutput = (code: OutputCode) => code === OUTPUT.sync || code === OUTPUT.black || code === OUTPUT.levelDac
/** Volts of a fixed stage; `level` is the board DC level of `levelDac`. */
export const fixedVoltage = (code: OutputCode, level: number, levels: StageLevels) =>
  code === OUTPUT.sync ? levels.syncTip : code === OUTPUT.black ? levels.black : level
/** The inverting path's output for `voltage`: black ↔ peak white. */
export const mirroredVoltage = (voltage: number, levels: StageLevels) => levels.black + levels.peakWhite - voltage

/** Output of one stage for input `voltage`: fixed, mirrored, or passed through (video, open channels). */
export function stageVoltage(code: OutputCode, level: number, voltage: number, levels: StageLevels): number {
  if (isFixedOutput(code)) return fixedVoltage(code, level, levels)
  return isInvertingOutput(code) ? mirroredVoltage(voltage, levels) : voltage
}

/** Level of a `levelPair` output at `time`: `high` for the first `duty` of each `period` from `origin`, else `low`. */
export function levelPairAt(time: number, origin: number, period: number, duty: number, high: number, low: number): number {
  const phase = (time - origin) / period
  return phase - Math.floor(phase) < duty ? high : low
}

/** Level of a `levelWave` output at `time`: step `floor(phase · slots)` of each `period` from `origin`, its levels at
 *  `levels[offset ..]`. */
export function levelWaveAt(time: number, origin: number, period: number, slots: number, levels: ArrayLike<number>, offset = 0): number {
  const phase = (time - origin) / period
  return levels[offset + Math.min(slots - 1, Math.floor((phase - Math.floor(phase)) * slots))]
}
