import { isAvgaRgbOutput } from '../../board/avgaOutput'
import { OUTPUT, fixedVoltage, isFixedOutput, isInvertingOutput, mirroredVoltage, type OutputCode } from '../../board/boardOutput'
import { chainOutputAt, type OutputChain } from '../../board/outputTimeline'
import { clamp } from '../../../core/math'
import type { ColorMode, ForeignSource, LineZone, SignalLevel, SignalSample, SourceInput, SourceSignal } from '../videoDriver'
import { foreignIndex } from '../foreignSource'
import { createCompositeEncoder } from './compositeEncoder'
import type { CompositeRaster } from './compositeRaster'
import { CLEAN, type CleanPart, type CompositeTiming } from './compositeTiming'

/**
 * The composite signal of the source, and through board stages: the only voltage model of the lab's source side.
 * Scope traces and readouts (`signalAt`) and the boards' video inputs (`inputVoltageAtCycle`) use it, so a readout
 * always equals the plotted trace and what the firmware's comparator sees. The source is the signal model (picture
 * luminance and the standard's burst, the encoder's: `timing.burstVoltage`) or the standard's encoder
 * (`compositeEncoder.ts`).
 */

/** Mid grey used when no source raster is available. */
export const DEFAULT_LUMINANCE = 0.46
/** Source luminance named as peak white / black from these. */
const PEAK_WHITE_THRESHOLD = 0.95
const BLACK_THRESHOLD = 0.05

const CLEAN_LEVEL: Record<CleanPart, SignalLevel> = ['sync', 'blanking', 'burst', 'black', 'active-video']

/** Level reached when the inverting path mirrors a clean level. */
const INVERTED_LEVEL: Record<SignalLevel, SignalLevel> = {
  'sync': 'peak-white',
  'blanking': 'peak-white',
  'black': 'peak-white',
  'peak-white': 'black',
  'active-video': 'active-video',
  'burst': 'burst',
}

export type CompositeSignal = ReturnType<typeof createCompositeSignal>

export function createCompositeSignal(timing: CompositeTiming, raster: CompositeRaster) {
  const { standard, lineCycles, frameCycles, lineZone, cleanPartAt, samplesPerLine, sampleOf, burstVoltage } = timing
  const { levels } = standard
  const luma = standard.colour.luma
  const encoder = createCompositeEncoder(timing, raster)

  const normalizeVoltage = (voltage: number) => clamp((voltage - levels.syncTip) / (levels.peakWhite - levels.syncTip), 0, 1)

  /** Named levels (burstAmplitude is a swing, not a level). */
  const namedLevels: readonly (readonly [SignalLevel, number])[] = [
    ['sync', levels.syncTip],
    ['blanking', levels.blanking],
    ['black', levels.black],
    ['peak-white', levels.peakWhite],
  ]
  const labels = new Map(namedLevels.map(([name]) => [name, name.replace('-', ' ')]))
  /** Name of a standard level equal to `voltage`; when several match (blanking = black) the sample's own level wins. */
  function levelName(level: SignalLevel, voltage: number): string | undefined {
    let first: SignalLevel | undefined
    for (const [name, levelVoltage] of namedLevels) {
      if (Math.abs(levelVoltage - voltage) >= 1e-6) continue
      if (name === level) return labels.get(name)
      first ??= name
    }
    return first && labels.get(first)
  }

  /** Signal sample (the level name is added only where it is shown: `signalAt`). */
  const sample = (zone: LineZone, level: SignalLevel, voltage: number): SignalSample => ({ zone, level, voltage, normalized: normalizeVoltage(voltage) })

  /** Level name of a board DC level. */
  const dcLevel = (voltage: number): SignalLevel => voltage <= (levels.syncTip + levels.black) / 2 ? 'sync'
    : voltage <= levels.black ? 'black' : voltage >= levels.peakWhite ? 'peak-white' : 'active-video'

  /** One board stage on a sample: a fixed level (sync, black, board DC level), the input mirrored, or passed. */
  function stageSample(input: SignalSample, code: OutputCode, level: number, u: number): SignalSample {
    if (isFixedOutput(code)) {
      const voltage = fixedVoltage(code, level, levels)
      return code === OUTPUT.sync || (isAvgaRgbOutput(code) && voltage === levels.syncTip) ? sample('sync-tip', 'sync', voltage) : sample(lineZone(u), code === OUTPUT.black ? 'black' : dcLevel(voltage), voltage)
    }
    if (!isInvertingOutput(code)) return input
    return sample(input.zone, INVERTED_LEVEL[input.level], mirroredVoltage(input.voltage, levels))
  }

  /** Source luminance (0..1) at (line, u); mid grey without a source. */
  function luminanceAt(pixels: Uint8ClampedArray | null, line: number, u: number): number {
    if (!pixels) return DEFAULT_LUMINANCE
    const offset = raster.pixelOffset(line, u)
    if (offset === null) return 0
    return (pixels[offset] * luma.r + pixels[offset + 1] * luma.g + pixels[offset + 2] * luma.b) / 255
  }

  /** Clean composite voltage of a part: `burst` = the burst's voltage there (`timing.burstVoltage`), `luminance` (0..1)
   *  of the picture. */
  function cleanVoltage(part: CleanPart, burst: number, luminance: number): number {
    switch (part) {
      case CLEAN.sync: return levels.syncTip
      case CLEAN.burst: return burst
      case CLEAN.black: return levels.black
      case CLEAN.picture: return levels.black + clamp(luminance, 0, 1) * (levels.peakWhite - levels.black)
      default: return levels.blanking
    }
  }

  /** Clean composite: the source signal at the first board's video input (and its 4051 `video` input). */
  function cleanSignalAt(line: number, u: number, luminance: number): SignalSample {
    const zone = lineZone(u)
    const part = cleanPartAt(line, u, zone)
    const voltage = cleanVoltage(part, part === CLEAN.burst ? burstVoltage(line, sampleOf(u)) : 0, luminance)
    if (part === CLEAN.sync) return sample('sync-tip', 'sync', voltage)
    if (part !== CLEAN.picture) return sample(zone, CLEAN_LEVEL[part], voltage)
    const y = clamp(luminance, 0, 1)
    return sample(zone, y >= PEAK_WHITE_THRESHOLD ? 'peak-white' : y <= BLACK_THRESHOLD ? 'black' : 'active-video', voltage)
  }

  /** Clean composite voltage (`cleanSignalAt`) at a source cycle, without allocating. */
  function cleanVoltageAtCycle(pixels: Uint8ClampedArray | null, cycle: number): number {
    const frameCycle = ((cycle % frameCycles) + frameCycles) % frameCycles
    const line = Math.floor(frameCycle / lineCycles) + 1
    const u = (frameCycle % lineCycles) / lineCycles
    const part = cleanPartAt(line, u, lineZone(u))
    return cleanVoltage(part, part === CLEAN.burst ? burstVoltage(line, sampleOf(u)) : 0, part === CLEAN.picture ? luminanceAt(pixels, line, u) : 0)
  }

  /**
   * Voltage at a board's video input at a source cycle: the source through the first `stages` board stages (source
   * side first). The firmware's comparator reads it on every `in ACSR`, so it does not allocate: the last fixed stage
   * sets the voltage (else the source: the encoded frame's sample at that time, or the clean composite), inverting
   * stages after it mirror it.
   */
  function inputVoltageAtCycle(source: SourceInput, cycle: number, codes: ArrayLike<OutputCode>, stageLevels: ArrayLike<number>, stages: number): number {
    let start = stages
    while (start > 0 && !isFixedOutput(codes[start - 1])) start--
    let voltage = start > 0 ? fixedVoltage(codes[start - 1], stageLevels[start - 1], levels)
      : source.encoded ? source.encoded[encodedIndex(cycle)] : cleanVoltageAtCycle(source.pixels, cycle)
    for (let stage = start; stage < stages; stage++) if (isInvertingOutput(codes[stage])) voltage = mirroredVoltage(voltage, levels)
    return voltage
  }

  /** Encoded frame sample holding a source cycle. */
  const encodedIndex = (cycle: number) => Math.floor(((((cycle % frameCycles) + frameCycles) % frameCycles) * samplesPerLine) / lineCycles)

  /** Mid grey raster: the encoder's picture without a source (as the model's `DEFAULT_LUMINANCE`). */
  let greyPixels: Uint8ClampedArray | null = null
  const sourcePixels = (pixels: Uint8ClampedArray | null) => pixels ?? (greyPixels ??= new Uint8ClampedArray(raster.width * raster.height * 4).fill(Math.round(DEFAULT_LUMINANCE * 255)))

  /** One frame of the standard encoder's composite of `pixels` (null: mid grey), for `SourceInput.encoded`. */
  const encode = (pixels: Uint8ClampedArray | null, colorMode: ColorMode) => encoder.encodeFrame(sourcePixels(pixels), colorMode)

  /** The encoder's sample shown at (line, u): the sample period holding that time (the scope plots plain samples). */
  function encodedSignalAt(line: number, u: number, pixels: Uint8ClampedArray | null, colorMode: ColorMode): SignalSample {
    const zone = lineZone(u)
    const part = cleanPartAt(line, u, zone)
    const voltage = encoder.sampleAt(sourcePixels(pixels), colorMode, line, sampleOf(u))
    if (part === CLEAN.sync) return sample('sync-tip', 'sync', voltage)
    if (part !== CLEAN.picture) return sample(zone, CLEAN_LEVEL[part], voltage)
    return sample(zone, dcLevel(voltage), voltage)
  }

  /** Sample `index` of the encoded frame of `pixels`, without encoding it. */
  const encodedSample = (pixels: Uint8ClampedArray | null, colorMode: ColorMode, index: number) =>
    encoder.sampleAt(sourcePixels(pixels), colorMode, Math.floor(index / samplesPerLine) + 1, index % samplesPerLine)

  /** Another standard's encoder sample at (line, u) of this standard's frame (`pixels` on its raster): its levels are
   *  named by this standard's, its zones are this standard's line zones. */
  function foreignSignalAt(line: number, u: number, pixels: Uint8ClampedArray | null, colorMode: ColorMode, foreign: ForeignSource): SignalSample {
    const voltage = foreign.from.encodedSample(pixels, colorMode, foreignIndex(foreign, (line - 1) * samplesPerLine + sampleOf(u)))
    return sample(lineZone(u), dcLevel(voltage), voltage)
  }

  /** Signal at (line, u) at the end of `chain` (`[]` = the source): what the scope plots and every readout shows. */
  function signalAt(chain: OutputChain, line: number, u: number, pixels: Uint8ClampedArray | null, source: SourceSignal, foreign?: ForeignSource): SignalSample {
    const { codes, levels: stageLevels } = chainOutputAt(chain, (line - 1 + u) * lineCycles)
    let signal = source === 'model' ? cleanSignalAt(line, u, luminanceAt(pixels, line, u))
      : foreign ? foreignSignalAt(line, u, pixels, source, foreign) : encodedSignalAt(line, u, pixels, source)
    for (let stage = 0; stage < codes.length; stage++) signal = stageSample(signal, codes[stage], stageLevels[stage], u)
    return { ...signal, levelName: levelName(signal.level, signal.voltage) }
  }

  return { normalizeVoltage, cleanVoltage, inputVoltageAtCycle, signalAt, encode, encodedSample, samplesPerFrame: encoder.frameSamples }
}
