import { isAvgaRgbOutput } from '../../board/avgaOutput'
import { OUTPUT } from '../../board/boardOutput'
import { switchIndexAt, type OutputChain, type OutputTimeline } from '../../board/outputTimeline'
import type { ColorMode, CompositeVideoDriver, DisplayMode, FrameContext, ReceiverLock, SourceInput, TvDecoding, VideoStandardDriver } from '../videoDriver'
import { palDriver } from '../pal/palDriver'
import { ntscDriver } from '../ntsc/ntscDriver'
import { FRAME_CYCLES, avgaCompatible, avgaCompositeLineTicks, SYNC_BITS, TICKS_PER_SECOND, median, orderedTimeline, syncCandidate, syncPulses, type OrderedTimeline, type SyncCandidate } from './avgaSync'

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
const COMPOSITE_STANDARDS: readonly CompositeVideoDriver[] = [palDriver, ntscDriver]

/** The composite standard (PAL or NTSC) whose line time AVGA's PB2 sync has, if any (the nearest one). */
function compositeStandardOf(timeline: OutputTimeline): CompositeVideoDriver | null {
  const period = avgaCompositeLineTicks(timeline)
  if (period === null) return null
  const error = (standard: CompositeVideoDriver) => Math.abs(period / (standard.lineDurationUs * (TICKS_PER_SECOND / 1_000_000)) - 1)
  const match = COMPOSITE_STANDARDS.filter((standard) => avgaCompatible(timeline, standard.lineDurationUs))
    .sort((a, b) => error(a) - error(b))[0]
  return match ?? null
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
  const ntscLike = palLike && Math.abs(lineUs / ntscDriver.lineDurationUs - 1) < Math.abs(lineUs / palDriver.lineDurationUs - 1)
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

  // One field (PAL: 312.5 lines, NTSC: 262.5, each broad-pulse group starts one) or one VGA frame per vertical marker.
  const markerSpacing = median(markers.slice(1).map((marker, index) => marker - markers[index]))
  const fieldLines = markerSpacing > period * 100 ? markerSpacing / period : ntscLike ? 262.5 : palLike ? 312.5 : 525
  const firstActiveLine = ntscLike ? 21 : palLike ? 23 : 35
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
  // A pulse half a line after the previous one is the odd field's offset line, not a line of the picture: counting it
  // would move that field's picture down a line.
  const lineSyncs = horizontal.pulses
    .filter((pulse, index, all) => pulse.width >= horizontal.width * 0.7 && pulse.width <= horizontal.width * 1.5
      && (index === 0 || pulse.start - all[index - 1].start >= period * 0.75))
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
  compositeView: palDriver,
  drawFrame(ctx, chain, source: SourceInput, displayMode: DisplayMode, colorMode: ColorMode, key: string, decoding?: TvDecoding) {
    const timeline = rgbTimeline(chain)
    if (!timeline) {
      black(ctx)
      return { vertical: false, notes: ['This monitor accepts AVGA RGB and sync, not PAL composite video.'] }
    }
    const standard = compositeStandardOf(timeline)
    const compositeView = standard !== null
    if (displayMode === 'raw' && standard) {
      // The raw signal is the composite view's (every line of the PAL- or NTSC-timed luma and sync).
      ctx.canvas.width = standard.rasterWidth
      ctx.canvas.height = standard.rasterHeight
      const lock = standard.drawFrame(ctx, chain, source, displayMode, colorMode, key, decoding)
      // The raw view has no lock of its own, but the Raw / TV toggle must stay.
      return { vertical: true, notes: [], ...lock, compositeView }
    }
    const lock = drawMonitorFrame(ctx, timeline)
    return { ...lock, ...(standard && lock.format ? { format: `${lock.format} · ${standard.name}` } : {}), compositeView }
  },
}

/** True when a composite TV has been given AVGA's separate RGB channel stream. */
export const hasAvgaRgb = (chain: OutputChain) =>
  chain.some((timeline) => timeline.codes.some((code) => (code & RGB_MASK) === OUTPUT.avgaRgb))
