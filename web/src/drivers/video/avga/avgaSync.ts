import { switchIndexAt, type OutputTimeline } from '../../board/outputTimeline'

export const TICKS_PER_SECOND = 10_000_000
export const FRAME_CYCLES = 400_000
export const SYNC_BITS = [1, 2] as const

export type Pulse = { start: number; width: number }
export type SyncCandidate = { bit: number; pulses: Pulse[]; period: number; width: number }
export type OrderedTimeline = Pick<OutputTimeline, 'at' | 'codes' | 'levels'>

export const median = (values: readonly number[]) => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length & 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

export function orderedTimeline(timeline: OutputTimeline): OrderedTimeline {
  const { at, codes } = timeline
  if (!codes.length) return { at, codes, levels: timeline.levels }

  const seam = timeline.seam ?? FRAME_CYCLES
  const before = switchIndexAt(at, seam)
  const firstIndex = before < 0 ? codes.length - 1 : before
  let count = 1
  for (let index = before + 1; index < at.length; index++) count++
  for (let index = 0; index < at.length && at[index] < seam; index++) count++

  const orderedAt = new Float64Array(count)
  const orderedCodes = new Uint8Array(count)
  const orderedLevels = new Float32Array(count)
  let destination = 0
  const append = (time: number, index: number) => {
    orderedAt[destination] = time
    orderedCodes[destination] = codes[index]
    orderedLevels[destination] = timeline.levels[index]
    destination++
  }

  append(seam - FRAME_CYCLES, firstIndex)
  for (let index = before + 1; index < at.length; index++) append(at[index] - FRAME_CYCLES, index)
  for (let index = 0; index < at.length && at[index] < seam; index++) append(at[index], index)
  return { at: orderedAt, codes: orderedCodes, levels: orderedLevels }
}

export function syncPulses(timeline: OrderedTimeline, bit: number): Pulse[] {
  const { at, codes } = timeline
  if (!codes.length) return []
  const pulses: Pulse[] = []
  let high = (codes[0] & bit) !== 0
  let start = 0
  let low = false
  for (let index = 1; index < codes.length; index++) {
    const nextHigh = (codes[index] & bit) !== 0
    if (high && !nextHigh) {
      start = at[index]
      low = true
    } else if (!high && nextHigh && low) {
      const width = at[index] - start
      if (width > 0) pulses.push({ start, width })
      low = false
    }
    high = nextHigh
  }
  return pulses
}

export function syncCandidate(timeline: OrderedTimeline, bit: number): SyncCandidate | null {
  const pulses = syncPulses(timeline, bit)
  const periods = pulses.slice(1).map((pulse, index) => pulse.start - pulses[index].start).filter((period) => period > 0)
  const period = median(periods)
  const width = median(pulses.map((pulse) => pulse.width))
  return pulses.length >= 3 && period >= 50 && period <= 2000 && width > 0
    ? { bit, pulses, period, width }
    : null
}


/** An AVGA line time this close (relative) to the standard's makes AVGA's composite sync usable as a composite signal. */
export const AVGA_LINE_TOLERANCE = 0.03

/** Whether AVGA's PB2 sync has this standard's line time (`lineUs`, e.g. 64 PAL, 63.56 NTSC), so the composite view applies. */
export const avgaCompatible = (timeline: OutputTimeline, lineUs: number) => {
  const period = avgaCompositeLineTicks(timeline)
  return period !== null && Math.abs(period / (lineUs * (TICKS_PER_SECOND / 1_000_000)) - 1) <= AVGA_LINE_TOLERANCE
}

/** The line period (ticks) of AVGA's composite sync on PB2 (the PAL- or NTSC-timed images), or null when it makes no line sync. */
export function avgaCompositeLineTicks(timeline: OutputTimeline): number | null {
  return syncCandidate(orderedTimeline(timeline), SYNC_BITS[1])?.period ?? null
}

/** The samples from `from` on, starting with the level in force at `from`. */
function newestSpan(timeline: OrderedTimeline, from: number): OrderedTimeline {
  const { at } = timeline
  if (!at.length || at[0] >= from) return timeline
  const first = Math.max(0, switchIndexAt(at, from))
  return {
    at: Float64Array.from(at.subarray(first), (time, index) => (index === 0 ? from : time)),
    codes: timeline.codes.slice(first),
    levels: timeline.levels.slice(first),
  }
}

/**
 * AVGA's timeline as a TV with a line flywheel sees it: the time axis scaled so a line lasts `lineCycles` exactly, in a
 * frame of `frameCycles` (the standard's: NTSC's is longer than the buffer, so only its newest frame's worth of signal
 * is kept; the board's clock is not a multiple of the 10 MHz axis: 64.04 µs lines shear a receiver that lays lines on a fixed grid).
 * The scaling is about `anchor` (a frame position, the seam of the chain's AVGA stage) so the newest signal stays in
 * place and the frame buffer's unavoidable hole (the frame shrinks by 0.06 %) falls at that seam, where the buffer
 * is discontinuous anyway, not in the middle of the signal (a hole in the vertical sync loses the lock).
 */
export function avgaRetimed(timeline: OutputTimeline, linePeriod: number, lineCycles: number, frameCycles: number, anchor = timeline.seam ?? FRAME_CYCLES): OutputTimeline {
  const scale = lineCycles / linePeriod
  const seam = timeline.seam ?? FRAME_CYCLES
  // Oldest first, as the signal happened (positions seam - FRAME_CYCLES ... seam), scaled about the anchor.
  const full = orderedTimeline(timeline)
  const ordered = newestSpan(full, seam - frameCycles / scale)
  const count = ordered.at.length
  const moved = (time: number) => anchor - (anchor - time) * scale
  const wrapped = (time: number) => (((time % frameCycles) + frameCycles) % frameCycles)
  const order = Array.from({ length: count }, (_, index) => index)
  const position = Float64Array.from(ordered.at, (time) => wrapped(moved(time)))
  order.sort((a, b) => position[a] - position[b])
  const at = new Float64Array(count)
  const codes = new Uint8Array(count)
  const levels = new Float32Array(count)
  order.forEach((source, index) => {
    at[index] = position[source]
    codes[index] = ordered.codes[source]
    levels[index] = ordered.levels[source]
  })
  const { clock } = timeline
  return {
    ...timeline,
    at,
    codes,
    levels,
    ...(clock ? { clock: { period: clock.period * scale, origin: wrapped(moved(clock.origin)) } } : {}),
    seam: wrapped(moved(seam)),
  }
}
