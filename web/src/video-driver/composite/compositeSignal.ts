import { OUTPUT, fixedVoltage, isFixedOutput, isInvertingOutput, mirroredVoltage, type OutputCode } from '../../board-driver/boardOutput'
import { chainOutputAt, type OutputChain } from '../../board-driver/outputTimeline'
import { clamp } from '../../math'
import type { LineZone, SignalLevel, SignalSample } from '../videoDriver'
import type { CompositeRaster } from './compositeRaster'
import type { CompositeTiming } from './compositeTiming'

/**
 * The composite signal of the source, and through board stages: the only voltage model of the lab's source side.
 * Scope traces and readouts (`signalAt`) and the boards' video inputs (`inputVoltageAtCycle`) use it, so a readout
 * always equals the plotted trace and what the firmware's comparator sees.
 */

/**
 * Model subcarrier of the source signal, in rad per line: the real one (PAL: 283.75 periods per line) would alias
 * on the scope canvas. The burst and the picture's hue error use it; the composite receiver decodes the real one.
 */
export const MODEL_SUBCARRIER_RAD_PER_LINE = 980
/** Mid grey used when no source raster is available. */
export const DEFAULT_LUMINANCE = 0.46
/** Source luminance named as peak white / black from these. */
const PEAK_WHITE_THRESHOLD = 0.95
const BLACK_THRESHOLD = 0.05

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
  const { standard, lineCycles, frameCycles, lineZone, lineClass, inSync, burstBlanked } = timing
  const { levels } = standard
  const luma = standard.colour.luma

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
    if (code === OUTPUT.sync) return sample('sync-tip', 'sync', levels.syncTip)
    if (code === OUTPUT.black) return sample(lineZone(u), 'black', levels.black)
    if (code === OUTPUT.levelDac) return sample(lineZone(u), dcLevel(level), level)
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

  /** Clean composite: the source signal at the first board's video input (and its 4051 `video` input). */
  function cleanSignalAt(line: number, u: number, luminance: number): SignalSample {
    if (inSync(line, u)) return sample('sync-tip', 'sync', levels.syncTip)
    const zone = lineZone(u)
    const type = lineClass(line)
    if (type === 'field-sync') return sample(zone, 'blanking', levels.blanking)
    if (zone === 'color-burst' && burstBlanked[line] !== 1) {
      return sample(zone, 'burst', levels.blanking + levels.burstAmplitude * Math.sin(u * MODEL_SUBCARRIER_RAD_PER_LINE))
    }
    if (zone !== 'active-video') return sample(zone, 'blanking', levels.blanking)
    if (type !== 'visible') return sample(zone, 'black', levels.black)
    const y = clamp(luminance, 0, 1)
    const level: SignalLevel = y >= PEAK_WHITE_THRESHOLD ? 'peak-white' : y <= BLACK_THRESHOLD ? 'black' : 'active-video'
    return sample(zone, level, levels.black + y * (levels.peakWhite - levels.black))
  }

  /** Clean composite voltage (`cleanSignalAt`) at a source cycle, without allocating. */
  function cleanVoltageAtCycle(pixels: Uint8ClampedArray | null, cycle: number): number {
    const frameCycle = ((cycle % frameCycles) + frameCycles) % frameCycles
    const line = Math.floor(frameCycle / lineCycles) + 1
    const u = (frameCycle % lineCycles) / lineCycles
    if (inSync(line, u)) return levels.syncTip
    const zone = lineZone(u)
    const type = lineClass(line)
    if (type === 'field-sync') return levels.blanking
    if (zone === 'color-burst' && burstBlanked[line] !== 1) return levels.blanking + levels.burstAmplitude * Math.sin(u * MODEL_SUBCARRIER_RAD_PER_LINE)
    if (zone !== 'active-video') return levels.blanking
    if (type !== 'visible') return levels.black
    return levels.black + clamp(luminanceAt(pixels, line, u), 0, 1) * (levels.peakWhite - levels.black)
  }

  /**
   * Voltage at a board's video input at a source cycle: the source through the first `stages` board stages (source
   * side first). The firmware's comparator reads it on every `in ACSR`, so it does not allocate: the last fixed stage
   * sets the voltage (else the clean composite), inverting stages after it mirror it.
   */
  function inputVoltageAtCycle(pixels: Uint8ClampedArray | null, cycle: number, codes: ArrayLike<OutputCode>, stageLevels: ArrayLike<number>, stages: number): number {
    let start = stages
    while (start > 0 && !isFixedOutput(codes[start - 1])) start--
    let voltage = start > 0 ? fixedVoltage(codes[start - 1], stageLevels[start - 1], levels) : cleanVoltageAtCycle(pixels, cycle)
    for (let stage = start; stage < stages; stage++) if (isInvertingOutput(codes[stage])) voltage = mirroredVoltage(voltage, levels)
    return voltage
  }

  /** Signal at (line, u) at the end of `chain` (`[]` = the source): what the scope plots and every readout shows. */
  function signalAt(chain: OutputChain, line: number, u: number, pixels: Uint8ClampedArray | null): SignalSample {
    const { codes, levels: stageLevels } = chainOutputAt(chain, (line - 1 + u) * lineCycles)
    let signal = cleanSignalAt(line, u, luminanceAt(pixels, line, u))
    for (let stage = 0; stage < codes.length; stage++) signal = stageSample(signal, codes[stage], stageLevels[stage], u)
    return { ...signal, levelName: levelName(signal.level, signal.voltage) }
  }

  return { normalizeVoltage, inputVoltageAtCycle, signalAt }
}
