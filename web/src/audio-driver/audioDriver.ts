import type { SignalSupport } from '../lab/signals'

/**
 * Audio driver contract (plug-in point; the lab does not play processed audio yet).
 *
 * A board switches its audio path with MCU outputs (board.json pin signals such as `audioInvert`). The firmware
 * names its driver in firmware.json (`audioDriver`). The board runtime records the driver's `controls` over time
 * on the shared source time axis (`AudioControlTimeline` in each board snapshot, one bit per control, in
 * `controls` order). An audio path (e.g. an AudioWorklet fed by the source player) resamples that timeline to
 * one control word per audio sample and runs the source audio through a `processor`.
 */
export interface AudioDriver {
  readonly name: string
  readonly description: string
  /** Board signals the driver reads, in bit order of the control words. */
  readonly controls: readonly string[]
  /** Board signals this driver handles (validation and the UI). */
  readonly signals: Readonly<Record<string, SignalSupport>>
  /** A processor with its own filter state, for one audio channel. */
  createProcessor(sampleRate: number): AudioProcessor
}

export interface AudioProcessor {
  /** Process `input` into `output` (same length); `controls[i]` = control bits (driver `controls` order) at sample i. */
  process(input: Float32Array, output: Float32Array, controls: Uint8Array): void
}

/** Control bits of a board over time (source cycles), as recorded by the board runtime. */
export type AudioControlTimeline = { at: Float64Array; values: Uint8Array }
