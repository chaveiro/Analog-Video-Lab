import type { LineZone } from '../videoDriver'

/**
 * Description of an analog composite TV standard (PAL, NTSC): the numbers every composite module reads. A standard
 * is plain data (`pal/palStandard.ts`); `createCompositeDriver` builds the video driver from it. Line ranges use
 * `LineRange` (1-based lines, `.5` = from / to mid-line).
 */
export type CompositeStandard = {
  /** Display name, e.g. 'PAL'. */
  readonly name: string
  readonly lines: number
  readonly frameRate: number
  readonly lineUs: number
  /** Source time axis: ticks per µs (a board clocked at this many MHz runs one CPU cycle per tick). */
  readonly ticksPerUs: number
  readonly raster: { readonly width: number; readonly height: number; readonly pixelAspect: readonly [number, number] }
  /** Composite levels in volts, sync tip = 0 V; `burstAmplitude` is the burst's swing around blanking. */
  readonly levels: {
    readonly syncTip: number
    readonly blanking: number
    readonly black: number
    readonly peakWhite: number
    readonly burstAmplitude: number
  }
  /** Horizontal timing in µs, in line order (sums to `lineUs`); the sync tip's start is 0H. */
  readonly lineTiming: readonly (readonly [LineZone, number])[]
  /** Vertical sync: pulse widths in µs, one pulse every half line from 0H inside their sequences. */
  readonly equalizingPulseUs: number
  readonly broadPulseUs: number
  readonly equalizingSequence: readonly LineRange[]
  readonly fieldSyncSequence: readonly LineRange[]
  /** Lines without colour burst, lines of the vertical blanking that may carry data, and each field's picture lines
   *  (interlaced into the raster rows: field 1 on even rows). */
  readonly burstBlanking: readonly LineRange[]
  readonly vbiLines: readonly LineRange[]
  readonly fields: readonly LineRange[]
  readonly colour: {
    /** Subcarrier periods per line. */
    readonly subcarrierPerLine: number
    /** The V component alternates line by line (PAL), so its burst phase does too. */
    readonly alternatingV: boolean
    /** Luma weights of R, G, B. */
    readonly luma: { readonly r: number; readonly g: number; readonly b: number }
    /** Colour difference matrix: R − Y = rV·V, G − Y = gU·U + gV·V, B − Y = bU·U. */
    readonly matrix: { readonly rV: number; readonly gU: number; readonly gV: number; readonly bU: number }
  }
  /** What a real TV accepts: the TV screens (both receivers) lock with these. Widths in µs, `fieldLines` in lines. */
  readonly receiver: {
    readonly lineSyncUs: Range
    readonly equalizingUs: Range
    readonly broadUs: Range
    /** Field syncs this many lines apart keep vertical hold. */
    readonly fieldLines: Range
    /** Line syncs this far (µs) from where the line oscillator expects one are followed. */
    readonly captureUs: number
  }
  /** The norm's tolerances (± µs around the nominal widths) and pulse counts: only the compliance check uses them. */
  readonly norm: {
    readonly lineSyncUs: number
    readonly equalizingUs: number
    readonly broadUs: number
    /** Equalizing pulses right before and right after each field's broad pulses. */
    readonly equalizingPulsesPerField: number
    readonly broadPulsesPerField: number
  }
}

/** Inclusive [min, max]. */
export type Range = readonly [min: number, max: number]

/**
 * Line range, inclusive, in line units. A whole number means the full line, `.5` the middle of the line (0H + half a
 * line):
 * - `first = 313`   → starts at the beginning of line 313
 * - `first = 313.5` → starts at the middle of line 313 (second half)
 * - `last = 625`    → ends at the end of line 625 (full line)
 * - `last = 3.5`    → ends at the middle of line 3 (first half only)
 */
export type LineRange = readonly [first: number, last: number]
/** Exclusive end of a range: a whole `last` covers the full line, a `.5` stops at mid-line. */
export const rangeEnd = (last: number) => (Number.isInteger(last) ? last + 1 : last)
/** True if `position` (`line` or `line + 0.5`) lies in any range. */
export const inRanges = (position: number, ranges: readonly LineRange[]) => ranges.some(([first, last]) => position >= first && position < rangeEnd(last))
/** True if either half of `line` belongs to one of the ranges. */
export const lineInSequence = (line: number, ranges: readonly LineRange[]) => inRanges(line, ranges) || inRanges(line + 0.5, ranges)
