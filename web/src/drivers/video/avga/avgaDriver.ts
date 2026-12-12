import { isAvgaRgbOutput, OUTPUT } from '../../board/boardOutput'
import { switchIndexAt, type OutputChain, type OutputTimeline } from '../../board/outputTimeline'
import type { ColorMode, DisplayMode, FrameContext, ReceiverLock, SourceInput, TvDecoding, VideoStandardDriver } from '../videoDriver'

const TICKS_PER_SECOND = 10_000_000
const FRAME_CYCLES = 400_000
const WIDTH = 640
const HEIGHT = 480
// Raster sizes of the common PC / PAL modes: the monitor measures the active lines and takes the nearest one.
const MODES = [
  { width: 320, height: 200 },
  { width: 320, height: 240 },
  { width: 384, height: 288 },
  { width: 640, height: 350 },
  { width: 640, height: 400 },
  { width: 640, height: 480 },
  { width: 768, height: 576 },
] as const
const RGB_MASK = 0xf0
const SYNC_BITS = [1, 2] as const

type Pulse = { start: number; width: number }
type SyncCandidate = { bit: number; pulses: Pulse[]; period: number; width: number }
type OrderedTimeline = Pick<OutputTimeline, 'at' | 'codes' | 'levels'>

const median = (values: readonly number[]) => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length & 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function orderedTimeline(timeline: OutputTimeline): OrderedTimeline {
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

function syncPulses(timeline: OrderedTimeline, bit: number): Pulse[] {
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

function syncCandidate(timeline: OrderedTimeline, bit: number): SyncCandidate | null {
  const pulses = syncPulses(timeline, bit)
  const periods = pulses.slice(1).map((pulse, index) => pulse.start - pulses[index].start).filter((period) => period > 0)
  const period = median(periods)
  const width = median(pulses.map((pulse) => pulse.width))
  return pulses.length >= 3 && period >= 50 && period <= 2000 && width > 0
    ? { bit, pulses, period, width }
    : null
}

function rgbTimeline(chain: OutputChain): OutputTimeline | null {
  const timeline = chain[chain.length - 1]
  return timeline?.codes.some(isAvgaRgbOutput) ? timeline : null
}

function black(ctx: FrameContext) {
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
}

function sampleIndex(timeline: OrderedTimeline, time: number): number {
  const first = timeline.at[0]
  const wrapped = time - FRAME_CYCLES * Math.floor((time - first) / FRAME_CYCLES)
  const index = switchIndexAt(timeline.at, wrapped)
  return index < 0 ? 0 : index
}

function sampleRgb(timeline: OrderedTimeline, time: number): number {
  const index = sampleIndex(timeline, time)
  return index >= 0 && isAvgaRgbOutput(timeline.codes[index]) ? timeline.levels[index] | 0 : 0
}

function drawMonitorFrame(ctx: FrameContext, timeline: OutputTimeline): ReceiverLock {
  const ordered = orderedTimeline(timeline)
  const syncs = SYNC_BITS.map((bit) => syncCandidate(ordered, bit)).filter((candidate): candidate is SyncCandidate => candidate !== null)
  const horizontal = syncs.sort((a, b) => a.period - b.period)[0]
  if (!horizontal) {
    black(ctx)
    return { vertical: false, notes: ['No horizontal sync detected.'] }
  }

  const period = horizontal.period
  const lineUs = period / (TICKS_PER_SECOND / 1_000_000)
  const palLike = lineUs >= 45
  const backPorch = (palLike ? 5.8 : 1.9) * (TICKS_PER_SECOND / 1_000_000)
  const activeWidth = (palLike ? 52 : 25.4) * (TICKS_PER_SECOND / 1_000_000)
  const otherBit = horizontal.bit === SYNC_BITS[0] ? SYNC_BITS[1] : SYNC_BITS[0]
  const otherPulses = syncPulses(ordered, otherBit)
  const otherPeriod = median(otherPulses.slice(1).map((pulse, index) => pulse.start - otherPulses[index].start))
  const separateVsync = otherPulses.some((pulse) => pulse.width >= period * 2)
    || otherPeriod >= period * 10
  const broadPulses = horizontal.pulses.filter((pulse) => pulse.width >= horizontal.width * 2.5)
  const compositeMarkers: number[] = []
  for (let index = 0; index < broadPulses.length; index++) {
    const pulse = broadPulses[index]
    if (index === 0 || pulse.start - broadPulses[index - 1].start > period * 2) compositeMarkers.push(pulse.start)
  }
  const markers = separateVsync ? otherPulses.map((pulse) => pulse.start) : compositeMarkers
  const vertical = markers.length > 0

  // One field (PAL: 312.5 lines, each broad-pulse group starts one) or one VGA frame per vertical marker.
  const markerSpacing = median(markers.slice(1).map((marker, index) => marker - markers[index]))
  const fieldLines = markerSpacing > period * 100 ? markerSpacing / period : palLike ? 312.5 : 525
  const firstActiveLine = palLike ? 23 : 35
  const activeLines = Math.max(1, Math.floor(fieldLines) - firstActiveLine - 2)
  const mode = MODES.reduce((best, candidate) => (Math.abs(candidate.height - activeLines) < Math.abs(best.height - activeLines) ? candidate : best))
  const { width: rasterWidth, height: rasterHeight } = mode
  if (ctx.canvas.width !== rasterWidth) ctx.canvas.width = rasterWidth
  if (ctx.canvas.height !== rasterHeight) ctx.canvas.height = rasterHeight
  const fieldSpan = fieldLines * period
  const frameEnd = ordered.at[0] + FRAME_CYCLES
  // The newest field the snapshot holds completely: a field crossing the seam would mix the newest and oldest data.
  let fieldStart = markers.length
    ? markers[markers.length - 1]
    : horizontal.pulses[horizontal.pulses.length - 1].start - fieldSpan
  for (let index = markers.length - 1; index >= 0 && fieldStart + fieldSpan > frameEnd; index--) fieldStart = markers[index]
  while (fieldStart + fieldSpan > frameEnd && fieldStart - fieldSpan >= ordered.at[0]) fieldStart -= fieldSpan

  // Lines are counted in line-sync pulses from the field's vertical sync, as the firmware counts them: interlaced
  // fields put their vertical sync half a line off the line grid, and a line found by time alone would move by a line
  // from one field to the next. Composite sync has about 5 lines of broad and equalizing pulses (other widths) first.
  const lineSyncs = horizontal.pulses
    .filter((pulse) => pulse.width >= horizontal.width * 0.7 && pulse.width <= horizontal.width * 1.5)
    .map((pulse) => pulse.start)
  let firstSync = 0
  while (firstSync < lineSyncs.length && lineSyncs[firstSync] < fieldStart) firstSync++
  const leadLines = separateVsync || !markers.length ? 0 : 5

  const image = ctx.createImageData(rasterWidth, rasterHeight)
  for (let y = 0; y < rasterHeight; y++) {
    const sourceLine = firstActiveLine + Math.floor((y * activeLines) / rasterHeight)
    const sync = lineSyncs[firstSync + sourceLine - leadLines]
    const lineStart = (sync ?? fieldStart + sourceLine * period) + horizontal.width + backPorch
    for (let x = 0; x < rasterWidth; x++) {
      const time = lineStart + ((x + 0.5) / rasterWidth) * activeWidth
      const packed = sampleRgb(ordered, time)
      const offset = (y * rasterWidth + x) * 4
      image.data[offset] = (packed >>> 16) & 0xff
      image.data[offset + 1] = (packed >>> 8) & 0xff
      image.data[offset + 2] = packed & 0xff
      image.data[offset + 3] = 0xff
    }
  }
  ctx.putImageData(image, 0, 0)
  const lineKhz = TICKS_PER_SECOND / period / 1000
  const fieldHz = markerSpacing > period * 100 ? TICKS_PER_SECOND / markerSpacing : 0
  const format = `AVGA ${rasterWidth}×${rasterHeight} · ${lineKhz.toFixed(1)} kHz${fieldHz ? ` / ${fieldHz.toFixed(1)} Hz` : ''}`
  return {
    vertical,
    format,
    notes: vertical ? [] : ['Horizontal sync found; no separate or broad vertical sync detected.'],
  }
}

/** Generic RGB CRT monitor: line, frame and blanking timing are recovered from the AVGA board's sync pins. */
export const avgaDriver: VideoStandardDriver = {
  name: 'AVGA RGB monitor',
  formatLabel: 'AVGA monitor',
  lines: 625,
  frameRate: 25,
  lineDurationUs: 64,
  cyclesPerSecond: TICKS_PER_SECOND,
  lineCycles: 640,
  frameCycles: FRAME_CYCLES,
  rasterWidth: WIDTH,
  rasterHeight: HEIGHT,
  pixelAspect: [1, 1] as const,
  rasterPosition(line, u) {
    if (line < 23 || line > 598 || u < 0 || u >= 1) return null
    return { x: u, y: (line - 23) / 576 }
  },
  screenPosition(line, u, displayMode: DisplayMode) {
    if (displayMode === 'tv' && (line < 23 || line > 598)) return null
    if (u < 0 || u > 1) return null
    return { x: u, y: displayMode === 'tv' ? (line - 23) / 576 : (line - 1) / 625 }
  },
  drawFrame(ctx, chain, _source: SourceInput, _displayMode: DisplayMode, _colorMode: ColorMode, _key: string, _decoding?: TvDecoding) {
    const timeline = rgbTimeline(chain)
    if (!timeline) {
      black(ctx)
      return { vertical: false, notes: ['This monitor accepts AVGA RGB and sync, not PAL composite video.'] }
    }
    return drawMonitorFrame(ctx, timeline)
  },
}

/** True when a composite TV has been given AVGA's separate RGB channel stream. */
export const hasAvgaRgb = (chain: OutputChain) =>
  chain.some((timeline) => timeline.codes.some((code) => (code & RGB_MASK) === OUTPUT.avgaRgb))
