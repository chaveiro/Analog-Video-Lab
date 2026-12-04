import type { ColorMode } from '../videoDriver'
import type { CompositeRaster } from './compositeRaster'
import { CLEAN, type CleanPart, type CompositeTiming } from './compositeTiming'

/**
 * The standard's encoder, a studio encoder for the source (BT.1700 Part B, Table 1 for PAL): the source raster
 * (R'G'B', the raster's pixels over the active line) made into the composite, sampled at 4 fsc on the source time axis
 * (PAL: 1135 samples a line, 17.734375 MHz).
 * - Y' (item 8) is resampled from the raster by a Kaiser-windowed sinc: flat (±0.1 dB) to the luma passband (6 MHz),
 *   40 dB down from where the raster's first image starts (pixel rate − passband).
 * - U' = 0.493 (B' − Y'), V' = 0.877 (R' − Y') (item 9) go through a Gaussian low-pass, −3 dB at the colour difference
 *   bandwidth (1.3 MHz; −28 dB at 4 MHz, item 10c: > 20 dB), which does not ring.
 * - C = U' sin ωt ± V' cos ωt (item 10d), V' changing sign line by line (+ on odd lines). On the 4 fsc grid one term is
 *   zero at each sample: U' on odd samples, V' on even ones.
 * - Composite = black + (Y' + C) × (white − black); sync, blanking and burst (item 10e: ±135° to U', 300 mV p-p) where
 *   the standard's timing puts them.
 * Y' and C are made apart, as for S-Video, then added: no luma notch, the receiver separates them. Black and white:
 * Y' only, no burst. A frame holds sample k of line L at (L − 1) × samplesPerLine + k, at (index + ½) sample periods
 * from the frame start.
 */

export type CompositeEncoder = ReturnType<typeof createCompositeEncoder>

/** Luma resampler stopband (dB): a Kaiser window's β and length follow from it and the transition band. */
const STOPBAND_DB = 40
/** Colour difference low-pass span, in Gaussian σ either side. */
const GAUSSIAN_SPAN = 3.5
/** Sample grid sin / cos (4 samples per subcarrier period). */
const S = [0, 1, 0, -1]
const C = [1, 0, -1, 0]

/** Modified Bessel function of the first kind, order 0 (Kaiser window). */
function besselI0(x: number): number {
  let sum = 1
  let term = 1
  for (let k = 1; term > 1e-12 * sum; k++) {
    term *= (x / (2 * k)) ** 2
    sum += term
  }
  return sum
}

/** Taps of a resampling low-pass: per output sample, its first source pixel, and the weights (DC gain 1) tap by tap:
 *  tap t of output sample i at `t × count + i` (a line is filtered one tap at a time over all its samples). */
type Resampler = { readonly taps: number; readonly count: number; readonly first: Int32Array; readonly weights: Float64Array }

/** A resampler over `half` pixels either side of each position (in pixels) of `positions`, weighted by `kernel`. */
function resampler(positions: Float64Array, half: number, kernel: (offset: number) => number): Resampler {
  const taps = 2 * half
  const count = positions.length
  const first = new Int32Array(count)
  const weights = new Float64Array(count * taps)
  positions.forEach((position, index) => {
    const from = Math.floor(position) - half + 1
    first[index] = from
    let sum = 0
    for (let tap = 0; tap < taps; tap++) sum += weights[tap * count + index] = kernel(position - (from + tap))
    for (let tap = 0; tap < taps; tap++) weights[tap * count + index] /= sum
  })
  return { taps, count, first, weights }
}

export function createCompositeEncoder(timing: CompositeTiming, raster: CompositeRaster) {
  const { standard, lines, lineUs, active, lineZone, lineClass, cleanPartAt } = timing
  const { levels, colour, encoder } = standard
  const { luma, differenceWeights } = colour
  const samplesPerLine = Math.round(colour.subcarrierPerLine * 4)
  const frameSamples = lines * samplesPerLine
  const sampleUs = lineUs / samplesPerLine
  const pictureRange = levels.peakWhite - levels.black
  const { width } = raster
  const pixelUs = (raster.activeSpan * lineUs) / width
  const pixelMHz = 1 / pixelUs

  /** Line fraction of sample k's time. */
  const uOf = (k: number) => (k + 0.5) / samplesPerLine
  /** The active line's samples: [pictureFirst, pictureEnd). */
  let pictureFirst = 0
  while (pictureFirst < samplesPerLine && lineZone(uOf(pictureFirst)) !== 'active-video') pictureFirst++
  let pictureEnd = pictureFirst
  while (pictureEnd < samplesPerLine && lineZone(uOf(pictureEnd)) === 'active-video') pictureEnd++
  /** Raster position (pixels, pixel centres at whole numbers) of each active-line sample. */
  const positions = Float64Array.from({ length: pictureEnd - pictureFirst }, (_, index) =>
    ((pictureFirst + index + 0.5) * sampleUs - active.start * lineUs) / pixelUs - 0.5)

  // Luma: passband to `lumaMHz`, stopband from the raster's first image; cutoff halfway, Kaiser length from the
  // transition band (Kaiser's formulas).
  const lumaStopMHz = pixelMHz - encoder.lumaMHz
  const lumaCutoff = (encoder.lumaMHz + lumaStopMHz) / 2 / pixelMHz
  const kaiserBeta = 0.5842 * (STOPBAND_DB - 21) ** 0.4 + 0.07886 * (STOPBAND_DB - 21)
  const lumaHalf = Math.ceil((STOPBAND_DB - 8) / (2.285 * 2 * Math.PI * ((lumaStopMHz - encoder.lumaMHz) / pixelMHz)) / 2)
  const lumaTaps = resampler(positions, lumaHalf, (offset) => {
    const ratio = offset / lumaHalf
    if (Math.abs(ratio) >= 1) return 0
    const x = 2 * Math.PI * lumaCutoff * offset
    return (x === 0 ? 1 : Math.sin(x) / x) * besselI0(kaiserBeta * Math.sqrt(1 - ratio * ratio))
  })
  // Colour difference: Gaussian, −3 dB at `chromaMHz` (σ in frequency = chromaMHz / √(ln 2)).
  const chromaSigma = (pixelMHz * Math.sqrt(Math.LN2)) / (2 * Math.PI * encoder.chromaMHz)
  const chromaTaps = resampler(positions, Math.ceil(GAUSSIAN_SPAN * chromaSigma), (offset) => Math.exp(-(offset * offset) / (2 * chromaSigma * chromaSigma)))

  /** One raster row as Y', U', V', with zeros either side (black beyond the picture): pixel j at `PAD + j`. */
  const PAD = Math.max(lumaTaps.taps, chromaTaps.taps)
  const rowY = new Float64Array(width + 2 * PAD)
  const rowU = new Float64Array(width + 2 * PAD)
  const rowV = new Float64Array(width + 2 * PAD)
  /** Load pixels [from, to) of raster row `row` (clipped to the raster) into the row buffers. */
  function loadRow(pixels: Uint8ClampedArray, row: number, from: number, to: number) {
    const start = Math.max(0, from)
    const end = Math.min(width, to)
    for (let j = start, offset = (row * width + start) * 4; j < end; j++, offset += 4) {
      const r = pixels[offset] / 255
      const g = pixels[offset + 1] / 255
      const b = pixels[offset + 2] / 255
      const y = luma.r * r + luma.g * g + luma.b * b
      rowY[PAD + j] = y
      rowU[PAD + j] = differenceWeights.u * (b - y)
      rowV[PAD + j] = differenceWeights.v * (r - y)
    }
  }

  const burstAngle = (colour.burstPhaseDeg * Math.PI) / 180
  const burstU = levels.burstAmplitude * Math.cos(burstAngle)
  const burstV = levels.burstAmplitude * Math.sin(burstAngle)
  /** Sign of V' on a line (item 10f: + on odd lines), and the 4 fsc grid phase of a line's sample k. */
  const vSign = (line: number) => (!colour.alternatingV || line & 1 ? 1 : -1)
  const phaseOf = (line: number, k: number) => ((line - 1) * samplesPerLine + k) & 3

  /** Composite (volts) of a sample outside the picture. */
  function structureVoltage(part: CleanPart, line: number, k: number, color: boolean): number {
    switch (part) {
      case CLEAN.sync: return levels.syncTip
      case CLEAN.black: return levels.black
      case CLEAN.burst: {
        if (!color) return levels.blanking
        const phase = phaseOf(line, k)
        return levels.blanking + burstU * S[phase] + vSign(line) * burstV * C[phase]
      }
      default: return levels.blanking
    }
  }

  /** Composite (volts) of active-line sample k of `line` from the Y' and the colour difference filtered there (the
   *  U' or V' term of C, whichever is not zero at that sample). */
  const { black } = levels
  function compositeVoltage(line: number, k: number, y: number, difference: number, color: boolean): number {
    if (!color) return black + pictureRange * y
    const phase = phaseOf(line, k)
    return black + pictureRange * (y + (phase & 1 ? S[phase] : vSign(line) * C[phase]) * difference)
  }
  /** Colour difference term at the sample of `phase`: U' on odd phases, V' on even ones. */
  const planeOf = (phase: number) => (phase & 1 ? rowU : rowV)

  const COUNT = pictureEnd - pictureFirst
  const { taps: LUMA_TAPS, weights: lumaWeights } = lumaTaps
  const { taps: CHROMA_TAPS, weights: chromaWeights } = chromaTaps
  /** First tap's index in the row buffers, per active-line sample. */
  const lumaStarts = lumaTaps.first.map((first) => PAD + first)
  const chromaStarts = chromaTaps.first.map((first) => PAD + first)
  /** Active-line sample `index` of the row buffers' line: Y', and the colour difference of `plane`. Summed tap by tap
   *  in the order `encodeFrame` sums them, so both give the same sample. */
  function filteredY(index: number): number {
    let y = 0
    for (let tap = 0; tap < LUMA_TAPS; tap++) y += lumaWeights[tap * COUNT + index] * rowY[lumaStarts[index] + tap]
    return y
  }
  function filteredDifference(index: number, plane: Float64Array): number {
    let difference = 0
    for (let tap = 0; tap < CHROMA_TAPS; tap++) difference += chromaWeights[tap * COUNT + index] * plane[chromaStarts[index] + tap]
    return difference
  }

  /** The frame without its picture (sync, blanking, burst, black), per colour mode: built on first use. */
  const structures = new Map<ColorMode, Float32Array>()
  function structure(colorMode: ColorMode): Float32Array {
    let frame = structures.get(colorMode)
    if (frame) return frame
    frame = new Float32Array(frameSamples)
    for (let line = 1; line <= lines; line++) {
      const base = (line - 1) * samplesPerLine
      for (let k = 0; k < samplesPerLine; k++) {
        const part = cleanPartAt(line, uOf(k))
        frame[base + k] = part === CLEAN.picture ? levels.black : structureVoltage(part, line, k, colorMode === 'color')
      }
    }
    structures.set(colorMode, frame)
    return frame
  }
  /** Picture lines and their raster rows. */
  const pictureLines = Array.from({ length: lines }, (_, index) => index + 1)
    .filter((line) => lineClass(line) === 'visible' && raster.rasterRow(line) !== null)

  /** One frame of the composite of `pixels` (RGBA raster): a new array. Each picture line is filtered one tap at a
   *  time over all its samples (no chain of dependent additions per sample). */
  const lineY = new Float64Array(COUNT)
  const lineDifference = new Float64Array(COUNT)
  function encodeFrame(pixels: Uint8ClampedArray, colorMode: ColorMode): Float32Array {
    const frame = structure(colorMode).slice()
    const color = colorMode === 'color'
    for (const line of pictureLines) {
      loadRow(pixels, raster.rasterRow(line) as number, 0, width)
      lineY.fill(0)
      for (let tap = 0; tap < LUMA_TAPS; tap++) {
        const at = tap * COUNT
        for (let index = 0; index < COUNT; index++) lineY[index] += lumaWeights[at + index] * rowY[lumaStarts[index] + tap]
      }
      if (color) {
        lineDifference.fill(0)
        // Samples alternate between the U' and the V' term: each parity reads one plane.
        for (let parity = 0; parity < 2; parity++) {
          const plane = planeOf(phaseOf(line, pictureFirst + parity))
          for (let tap = 0; tap < CHROMA_TAPS; tap++) {
            const at = tap * COUNT
            for (let index = parity; index < COUNT; index += 2) lineDifference[index] += chromaWeights[at + index] * plane[chromaStarts[index] + tap]
          }
        }
      }
      const base = (line - 1) * samplesPerLine + pictureFirst
      for (let index = 0; index < COUNT; index++) frame[base + index] = compositeVoltage(line, pictureFirst + index, lineY[index], lineDifference[index], color)
    }
    return frame
  }

  /** Sample k of `line` of the composite of `pixels`, without encoding the frame (equal to `encodeFrame`'s). */
  function sampleAt(pixels: Uint8ClampedArray, colorMode: ColorMode, line: number, k: number): number {
    const color = colorMode === 'color'
    const part = cleanPartAt(line, uOf(k))
    if (part !== CLEAN.picture) return Math.fround(structureVoltage(part, line, k, color))
    const row = raster.rasterRow(line)
    if (row === null) return Math.fround(levels.black)
    const index = k - pictureFirst
    const lumaFrom = lumaTaps.first[index]
    const chromaFrom = chromaTaps.first[index]
    loadRow(pixels, row, Math.min(lumaFrom, chromaFrom), Math.max(lumaFrom + LUMA_TAPS, chromaFrom + CHROMA_TAPS))
    const difference = color ? filteredDifference(index, planeOf(phaseOf(line, k))) : 0
    return Math.fround(compositeVoltage(line, k, filteredY(index), difference, color))
  }

  return { samplesPerLine, frameSamples, encodeFrame, sampleAt }
}
