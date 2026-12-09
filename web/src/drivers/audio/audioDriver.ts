import type { SignalSupport } from '../../core/signals'

/**
 * Audio driver contract.
 *
 * A board switches its audio path with MCU outputs (board.json pin signals such as `audioInvert`); its board.json
 * names the driver that models that path (`audioDriver`). The board runtime records the driver's `controls` over time
 * on the shared source time axis (`AudioControlTimeline` in each board snapshot, one bit per control, in
 * `controls` order). The lab's audio path (audioWorklet.ts, fed by the source player) lays that timeline on the
 * audio clock, the control changes at their exact times inside each step, and runs the source audio through a
 * `processor` per board.
 */
export interface AudioDriver {
  readonly name: string
  readonly description: string
  /** Board signals the driver reads, in bit order of the control words. */
  readonly controls: readonly string[]
  /** Board signals this driver handles (validation and the UI). */
  readonly signals: Readonly<Record<string, SignalSupport>>
  /** The board makes its own sound (e.g. a DAC the firmware writes): the stage ignores its audio input, and the
   *  lab runs its chain without a source player. */
  readonly generator?: boolean
  /** A processor with its own filter state, for the board's audio path. */
  createProcessor(): AudioProcessor
}

export interface AudioProcessor {
  /**
   * One step of `duration` seconds. The input runs linearly over the step from `from` to `to` ([left, right]); the
   * control bits (driver `controls` order) are `bits[k]` up to fraction `ends[k]` of the step (k < `count`,
   * `ends[count - 1]` = 1), so the switches act at their exact times. Writes to `out` the output at the end of the
   * step ([0] left, [1] right) and its mean over the step ([2], [3]). The boards' processed path is mono and takes
   * the left (mono) input, sent to both outputs; a direct path keeps each channel.
   */
  step(from: Float64Array, to: Float64Array, duration: number, ends: Float64Array, bits: Uint8Array, count: number, out: Float64Array): void
}

/** Control bits of a board over time (source cycles), as recorded by the board runtime. */
export type AudioControlTimeline = { at: Float64Array; values: Uint8Array }
