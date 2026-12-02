import type { SignalSupport } from '../lab/signals'

/**
 * Audio driver contract.
 *
 * A board switches its audio path with MCU outputs (board.json pin signals such as `audioInvert`). The firmware
 * names its driver in firmware.json (`audioDriver`). The board runtime records the driver's `controls` over time
 * on the shared source time axis (`AudioControlTimeline` in each board snapshot, one bit per control, in
 * `controls` order). The lab's audio path (audioWorklet.ts, fed by the source player) lays that timeline on the
 * audio clock, one control word per audio sample, and runs the source audio through a `processor` per board.
 */
export interface AudioDriver {
  readonly name: string
  readonly description: string
  /** Board signals the driver reads, in bit order of the control words. */
  readonly controls: readonly string[]
  /** Board signals this driver handles (validation and the UI). */
  readonly signals: Readonly<Record<string, SignalSupport>>
  /** A processor with its own filter state, for the board's audio path. */
  createProcessor(sampleRate: number): AudioProcessor
}

export interface AudioProcessor {
  /**
   * Process one block (all arrays the same length); `controls[i]` = control bits (driver `controls` order) at sample
   * i. The boards' processed path is mono and takes the left (mono) input, sent to both outputs; a direct path passes
   * each channel. For a mono block `right === left` and `outRight === outLeft`. Returns true when the outputs may
   * differ (some samples passed direct), false when both are the processed signal all through.
   */
  process(left: Float32Array, right: Float32Array, outLeft: Float32Array, outRight: Float32Array, controls: Uint8Array): boolean
}

/** Control bits of a board over time (source cycles), as recorded by the board runtime. */
export type AudioControlTimeline = { at: Float64Array; values: Uint8Array }
