import { lastGeneratorStage, type OutputChain } from '../../board-driver/outputTimeline'
import { round } from '../../math'
import type { ColorMode, CompositeVideoDriver, DisplayMode, FrameContext, ReceiverLock, SourceInput } from '../videoDriver'
import { createCompositeRaster } from './compositeRaster'
import { createCompositeReceiver, type ReceiverHead } from './compositeReceiver'
import { createCompositeSignal } from './compositeSignal'
import type { CompositeStandard } from './compositeStandard'
import { createCompositeTiming } from './compositeTiming'
import { createMuxRenderer } from './muxRenderer'
import { createMuxSync } from './muxSync'
import { createSyncSeparator } from './syncSeparator'
import { createVerticalHold } from './verticalHold'

/**
 * Video driver of a composite standard: the signal model (scope, board inputs) and the two TV screens: board chains
 * on the source (`muxRenderer`), and the composite receiver for chains with a board that generates its whole signal
 * (from its last generator stage on) and for the source made by the standard's encoder. Both screens lock with one
 * sync separator and vertical oscillator.
 */
export function createCompositeDriver(standard: CompositeStandard): CompositeVideoDriver {
  const timing = createCompositeTiming(standard)
  const raster = createCompositeRaster(timing)
  const signal = createCompositeSignal(timing, raster)
  const separator = createSyncSeparator(timing)
  const verticalRoll = createVerticalHold(timing.lines)
  const drawMuxFrame = createMuxRenderer(timing, raster, signal, createMuxSync(timing, separator), verticalRoll)
  const receiver = createCompositeReceiver(timing, separator)

  function drawFrame(ctx: FrameContext, chain: OutputChain, source: SourceInput, displayMode: DisplayMode, colorMode: ColorMode, key: string): ReceiverLock | null {
    const generator = lastGeneratorStage(chain)
    let head: ReceiverHead
    if (generator >= 0) head = { generator }
    // The standard encoder's source: the encoded frame through the chain's stages, decoded as a TV does.
    else if (source.encoded) head = { encoded: source.encoded }
    else return drawMuxFrame(ctx, chain, source.pixels, displayMode, colorMode, key)
    // Without vertical lock the TV view shows the frame's lines rolling, as for the mux chains.
    let roll: number | null = null
    const lock = receiver.drawFrame(ctx, chain, head, displayMode, colorMode, key, {
      raw: raster.rawRows,
      unlockedTv: (row) => raster.rawRows[(raster.tvRawIndex[row] + (roll ??= verticalRoll(key, false))) % timing.lines],
    })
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
