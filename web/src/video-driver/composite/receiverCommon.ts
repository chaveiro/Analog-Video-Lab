import type { LineZone, LineZoneSpan } from '../videoDriver'
import type { CompositeTiming } from './compositeTiming'

/**
 * What the two TV receivers of generated and encoded signals share (`compositeReceiver.ts`: the sampled composite;
 * `modelReceiver.ts`: the digital model): the burst gate's timing, the colour killer and the ACC range.
 */

/** Colour killer: weaker bursts (volts) or fewer lines with burst. */
export const MIN_BURST = 0.02
export const MIN_BURST_LINES = 50
/** ACC: the chroma gain range. */
export const ACC_RANGE = [0.25, 4] as const
/** Line timing check: the burst length is measured on every this many lines with burst, searched at most
 *  `BURST_SEARCH_US` after the line sync's trailing edge. */
export const MEASURE_EVERY_LINES = 24
export const BURST_SEARCH_US = 5

/** Median of `values[0..count)` (sorted in place; a few values: a burst gate's periods). */
export function medianOf(values: Float64Array, count: number): number {
  const used = values.subarray(0, count).sort()
  return count & 1 ? used[count >> 1] : (used[count / 2 - 1] + used[count / 2]) / 2
}

/** Where a receiver looks for the burst, after a line sync's trailing edge (µs): the middle of the standard's burst,
 *  and the end of the search window (`BURST_SEARCH_US`, within the back porch: where the standard's picture starts). */
export function burstWindow(timing: CompositeTiming): { middleUs: number; searchUs: number } {
  const { active, lineUs } = timing
  const zone = (name: LineZone) => timing.lineZones.find((span) => span.zone === name) as LineZoneSpan
  return {
    middleUs: ((zone('color-burst').start + zone('color-burst').end) / 2 - zone('sync-tip').end) * lineUs,
    searchUs: Math.min(BURST_SEARCH_US, (active.start - zone('sync-tip').end) * lineUs),
  }
}
