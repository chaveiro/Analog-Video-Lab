import { lastGeneratorStage, type OutputChain } from '../../board/outputTimeline'
import { round } from '../../../core/math'
import type { ColorMode, CompositeVideoDriver, DisplayMode, FrameContext, ReceiverLock, SourceInput, TvDecoding } from '../videoDriver'
import { createCompositeRaster } from './compositeRaster'
import { createCompositeReceiver, type ReceiverHead } from './compositeReceiver'
import { createCompositeSignal } from './compositeSignal'
import type { CompositeStandard } from './compositeStandard'
import { createCompositeTiming } from './compositeTiming'
import { createFrameLock, type RowLines } from './frameLock'
import { createModelReceiver } from './modelReceiver'
import { createMuxRenderer } from './muxRenderer'
import { createMuxSync } from './muxSync'
import { createSyncSeparator } from './syncSeparator'
import { createVerticalHold } from './verticalHold'
import { isAvgaRgbOutput } from '../../board/avgaOutput'
import { AVGA_LINE_TOLERANCE, TICKS_PER_SECOND, avgaCompositeLineTicks, avgaRetimed } from '../avga/avgaSync'

/**
 * Video driver of a composite standard: the signal model (scope, board inputs) and the TV screens: board chains on
 * the source (`muxRenderer`); chains with a board that generates its whole signal (from its last generator stage on),
 * by the digital model receiver (`modelReceiver`) or the sampled composite receiver (`compositeReceiver`) as the
 * screen's decoding says; and the source made by the standard's encoder (the composite receiver). All screens lock
 * with one sync separator and vertical oscillator; the two receivers share the frame lock (`frameLock`).
 */
export function createCompositeDriver(standard: CompositeStandard): CompositeVideoDriver {
  const timing = createCompositeTiming(standard)
  const raster = createCompositeRaster(timing)
  const signal = createCompositeSignal(timing, raster)
  const separator = createSyncSeparator(timing)
  const verticalRoll = createVerticalHold(timing.lines)
  const drawMuxFrame = createMuxRenderer(timing, raster, signal, createMuxSync(timing, separator), verticalRoll)
  const frameLock = createFrameLock(timing, separator)
  const receiver = createCompositeReceiver(timing, separator, frameLock)
  const modelReceiver = createModelReceiver(timing, separator, frameLock)

  function drawFrame(ctx: FrameContext, chain: OutputChain, source: SourceInput, displayMode: DisplayMode, colorMode: ColorMode, key: string,
    decoding: TvDecoding = 'exact'): ReceiverLock | null {
    // AVGA's RGB is seen as its luma on PB2's composite sync, when that has this standard's line time (PAL 64 µs, NTSC 63.56 µs).
    // Its line time is made exact, as a TV's line flywheel does.
    for (let stage = 0; stage < chain.length; stage++) {
      if (!chain[stage].codes.some(isAvgaRgbOutput)) continue
      const period = avgaCompositeLineTicks(chain[stage])
      if (period === null || Math.abs(period / (timing.lineUs * (TICKS_PER_SECOND / 1_000_000)) - 1) > AVGA_LINE_TOLERANCE) {
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, raster.width, raster.height)
        return { vertical: false, notes: ['AVGA RGB is not a PAL or NTSC composite signal.'] }
      }
      // The boards after it (an overlay, a re-encoder) follow its lines: on the same time scale, or they would slide against it.
      const anchor = chain[stage].seam
      chain = chain.map((timeline, index) => (index >= stage ? avgaRetimed(timeline, period, timing.lineCycles, timing.frameCycles, anchor) : timeline))
      break
    }
    const generator = lastGeneratorStage(chain)
    let head: ReceiverHead
    if (generator >= 0) head = { generator }
    // The standard encoder's source: the encoded frame through the chain's stages, decoded as a TV does.
    else if (source.encoded) head = { encoded: source.encoded }
    else return drawMuxFrame(ctx, chain, source.pixels, displayMode, colorMode, key)
    // Without vertical lock the TV view shows the frame's lines rolling, as for the mux chains.
    let roll: number | null = null
    const rows: RowLines = {
      raw: raster.rawRows,
      unlockedTv: (row) => raster.rawRows[(raster.tvRawIndex[row] + (roll ??= verticalRoll(key, false))) % timing.lines],
    }
    const lock = 'generator' in head && decoding === 'model'
      ? modelReceiver.drawFrame(ctx, chain, head.generator, displayMode, colorMode, key, rows)
      : receiver.drawFrame(ctx, chain, head, displayMode, colorMode, key, rows)
    if (lock?.vertical) verticalRoll(key, true)
    return lock
  }

  return {
    name: standard.name,
    formatLabel: `${standard.name} ${standard.lines} / ${round(standard.frameRate * 2, 2)}i · ${raster.width}×${raster.height}`,
    lines: standard.lines,
    frameRate: standard.frameRate,
    lineDurationUs: standard.lineUs,
    cyclesPerSecond: standard.ticksPerUs * 1_000_000,
    lineCycles: timing.lineCycles,
    frameCycles: timing.frameCycles,
    rasterWidth: raster.width,
    rasterHeight: raster.height,
    pixelAspect: standard.raster.pixelAspect,
    composite: {
      levels: timing.levels,
      lineZones: timing.lineZones,
      lineZone: timing.lineZone,
      lineZoneName: timing.lineZoneName,
      signalAt: signal.signalAt,
      inputVoltageAtCycle: signal.inputVoltageAtCycle,
      encode: signal.encode,
      samplesPerFrame: signal.samplesPerFrame,
      encodedSample: signal.encodedSample,
    },
    rasterPosition: raster.rasterPosition,
    screenPosition: raster.screenPosition,
    drawFrame,
  }
}
