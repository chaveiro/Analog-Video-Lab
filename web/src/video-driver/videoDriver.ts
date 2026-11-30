/**
 * Video-standard driver contract.
 *
 * A driver owns every standard-specific number (line count, line timing,
 * field sync pattern, voltage levels, raster geometry) and is the only code
 * that turns source pixels into a composite signal. It never loads media:
 * the app samples the source (`videoSource.ts` player, files converted by
 * `media.ts`, still images such as test cards via `sourceRaster.ts`) at the
 * driver's raster geometry, and hands it over as RGBA pixels.
 * The scopes, frame canvases and the firmware comparator talk exclusively to
 * a driver, so PAL can be replaced by e.g. NTSC by implementing this
 * interface and selecting it in `videoStandard.ts`.
 */

export type PortEvent = { cycle: number; port: 'B' | 'D'; value: number }
export type MuxCode = number
export type SignalLayer = 'original' | 'encoded' | 'decoded'
/** Firmware port writes feeding a layer: `encoded` uses the encoder, `decoded` both (encoder, then decoder). */
/**
 * Firmware 4051 mux timelines feeding a layer: `encoded` uses the encoder, `decoded` both (encoder, then decoder).
 * Typed arrays, built once per snapshot in the firmware worker and passed on without per-event objects.
 */
export type PortStreams = { encoder?: MuxTimeline; decoder?: MuxTimeline }
export type DisplayMode = 'raw' | 'tv'
export type ColorMode = 'bw' | 'color'
/** 2D context a frame is drawn on: a page canvas or an OffscreenCanvas in a render worker. */
export type FrameContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

// what kind of line it is (the vertical position in the frame).
export type LineClass = 'field-sync' | 'vbi' | 'visible' | 'field-blanking'
// where a point sits within a 64 µs line. (is colored on scope)
export type LineZone = 'front-porch' | 'sync-tip' | 'breezeway' | 'color-burst' | 'back-porch' | 'active-video' | 'right-blanking'
// what the composite signal is doing at that point.
export type SignalLevel = 'sync' | 'blanking' | 'burst' | 'black' | 'active-video' | 'peak-white'

/** Horizontal zone span, as line fractions `u` in [0, 1). */
export type LineZoneSpan = { zone: LineZone; start: number; end: number }

/** Composite signal at one (line, u) point. */
export type SignalSample = {
  zone: LineZone
  level: SignalLevel
  /** Volts, sync tip = 0 V. */
  voltage: number
  /** 0..1 between sync tip and peak white, for scope/raster plotting. */
  normalized: number
  /** Name of the standard level when `voltage` equals one (e.g. 'blanking'). */
  levelName?: string
}

/** 4051 mux select codes on PORTD PD3-PD5. Board level, independent of the video standard. */
export const MUX_MASK = 0x38
export const MUX = {
  video: 0x00,
  black: 0x08,
  invertedBurst: 0x10,
  invertedVideo: 0x20,
  sync: 0x28,
} as const
export const MUX_CODES: readonly MuxCode[] = Object.values(MUX)

// ---------------------------------------------------------------------------
// Shared helpers: independent of the video standard, used by every driver.
// ---------------------------------------------------------------------------

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * Line range, inclusive, in line units. A whole number means the full line,
 * `.5` means the middle of the line (0H + half a line):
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

/** Frame length in firmware CPU cycles (every driver provides these). */
export type CycleGeometry = { readonly lineCycles: number; readonly frameCycles: number }

/** (line, u) of a CPU cycle within the frame; line is 1-based. */
export function framePosition(cycle: number, { lineCycles, frameCycles }: CycleGeometry): { line: number; u: number } {
  const frameCycle = ((cycle % frameCycles) + frameCycles) % frameCycles
  return { line: Math.floor(frameCycle / lineCycles) + 1, u: (frameCycle % lineCycles) / lineCycles }
}

/** Name of a standard level equal to `voltage`; when several match (e.g. blanking = black) the sample's own level wins. */
export function createLevelNamer(levels: readonly (readonly [SignalLevel, number])[], epsilon = 1e-6) {
  const labels = new Map(levels.map(([name]) => [name, name.replace('-', ' ')]))
  return (level: SignalLevel, voltage: number): string | undefined => {
    let first: SignalLevel | undefined
    for (const [name, levelVoltage] of levels) {
      if (Math.abs(levelVoltage - voltage) >= epsilon) continue
      if (name === level) return labels.get(name)
      first ??= name
    }
    return first && labels.get(first)
  }
}

// --- 4051 board behaviour ---------------------------------------------------

/** 4051 inputs driven by the inverting video path (`vi` and `bi`). */
export const isInvertingPath = (muxCode: MuxCode) => muxCode === MUX.invertedVideo || muxCode === MUX.invertedBurst

/** Level reached when the inverting path mirrors a clean level. */
export const INVERTED_LEVEL: Record<SignalLevel, SignalLevel> = {
  'sync': 'peak-white',
  'blanking': 'peak-white',
  'black': 'peak-white',
  'peak-white': 'black',
  'active-video': 'active-video',
  'burst': 'burst',
}

/** Standard levels the 4051 needs: its fixed DC inputs (sync, black) and the inverting-path mirror (black ↔ peak white). */
export type MuxLevels = { readonly syncTip: number; readonly black: number; readonly peakWhite: number }

/** Driver sample constructor; with `out` the sample is written into it instead of allocated. */
export type SampleFactory = (zone: LineZone, level: SignalLevel, voltage: number, out?: SignalSample) => SignalSample

/**
 * 4051 mux stages for a driver's levels.
 * - `muxOutput`: 4051 output for `muxCode` when its video inputs carry `input` (the clean composite on
 *   the encoder, the encoded composite on the decoder):
 *   `sync` / `black` are fixed DC inputs, independent of the input; `vi` / `bi` take the inverting path,
 *   the input mirrored so black ↔ peak white; `vn` (and unused codes) pass the input unchanged.
 * - `applyMuxChain`: `muxOutput` for each code in order (encoder first, then decoder).
 * With `out`, a changed sample is written into it (`out` may be `input`).
 */
export function createMuxChain(levels: MuxLevels, sample: SampleFactory, lineZone: (u: number) => LineZone) {
  function muxOutput(input: SignalSample, muxCode: MuxCode, u: number, out?: SignalSample): SignalSample {
    if (muxCode === MUX.sync) return sample('sync-tip', 'sync', levels.syncTip, out)
    if (muxCode === MUX.black) return sample(lineZone(u), 'black', levels.black, out)
    if (!isInvertingPath(muxCode)) return input
    return sample(input.zone, INVERTED_LEVEL[input.level], levels.black + levels.peakWhite - input.voltage, out)
  }

  function applyMuxChain(input: SignalSample, codes: readonly MuxCode[], u: number, out?: SignalSample): SignalSample {
    let signal = input
    for (let index = 0; index < codes.length; index++) signal = muxOutput(signal, codes[index], u, out)
    return signal
  }

  return { muxOutput, applyMuxChain }
}

// --- Firmware mux-switch history (PORTD writes) ------------------------------

/** PORTD writes of one events array, sorted by position in the frame (CPU cycles from line 1). */
export type MuxTimeline = { at: Float64Array; codes: Uint8Array }
export const EMPTY_TIMELINE: MuxTimeline = { at: new Float64Array(0), codes: new Uint8Array(0) }

export function muxTimeline(events: readonly PortEvent[], { frameCycles }: CycleGeometry): MuxTimeline {
  const writes = events
    .filter((event) => event.port === 'D')
    .map((event) => ({ at: ((event.cycle % frameCycles) + frameCycles) % frameCycles, cycle: event.cycle, code: event.value & MUX_MASK }))
    .sort((a, b) => a.at - b.at || a.cycle - b.cycle)
  return { at: Float64Array.from(writes, (write) => write.at), codes: Uint8Array.from(writes, (write) => write.code) }
}

/** 4051 select code held by PORTD at (line, u): the last write at or before that point of the frame. */
export function timelineCodeAt({ at, codes }: MuxTimeline, line: number, u: number, { lineCycles }: CycleGeometry): MuxCode {
  if (codes.length === 0) return MUX.video
  const target = (line - 1 + u) * lineCycles
  let low = 0
  let high = codes.length - 1
  let found = -1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (at[middle] <= target) {
      found = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  // Before the first write of the frame PORTD still holds the previous frame's last code.
  return codes[found >= 0 ? found : codes.length - 1]
}

/** 4051 codes along the chain of a layer at (line, u): encoder first, then decoder. */
export function layerMuxCodes(layer: SignalLayer, line: number, u: number, ports: PortStreams, geometry: CycleGeometry): MuxCode[] {
  if (layer === 'original') return []
  const encoderCode = timelineCodeAt(ports.encoder ?? EMPTY_TIMELINE, line, u, geometry)
  if (layer === 'encoded') return [encoderCode]
  return [encoderCode, timelineCodeAt(ports.decoder ?? EMPTY_TIMELINE, line, u, geometry)]
}

export interface VideoStandardDriver {
  readonly name: string
  readonly formatLabel: string

  /** Total lines per frame (1-based line numbers). */
  readonly lines: number
  readonly frameRate: number
  readonly lineDurationUs: number
  /** Firmware CPU cycles per line / per frame. */
  readonly lineCycles: number
  readonly frameCycles: number

  readonly rasterWidth: number
  readonly rasterHeight: number
  /** Pixel aspect ratio (width : height) of a raster pixel. */
  readonly pixelAspect: readonly [number, number]
  /** Comparator threshold of the sync slicer, volts (ACO = 1 above it). */
  readonly syncSliceVoltage: number

  /** Horizontal line timing, in line order. */
  readonly lineZones: readonly LineZoneSpan[]

  // Timing
  lineZone(u: number): LineZone
  lineZoneName(line: number, u: number): string

  // Voltage – the only voltage output of a driver. Scope traces and every
  // voltage readout use it, so a readout always equals the plotted trace.
  // `pixels`: RGBA source raster (rasterWidth × rasterHeight), null = mid grey.
  layerSignalAt(
    layer: SignalLayer,
    line: number,
    u: number,
    pixels: Uint8ClampedArray | null,
    ports?: PortStreams,
  ): SignalSample

  // Source raster
  /** Normalized (0..1) source-raster point shown at (line, u), or null outside the picture. */
  rasterPosition(line: number, u: number): { x: number; y: number } | null

  /**
   * Composite voltage at X1 pin 20 (the board's video input: pin 20 of the input SCART connector X1) at a CPU
   * cycle (exact line position), as output by the
   * 4051 for `muxCode`. Encoder input: `MUX.video`; decoder input: encoder mux code.
   * Read by the firmware comparator on every `in ACSR`, so it must not allocate.
   */
  sourceVoltageAtCycle(pixels: Uint8ClampedArray | null, cycle: number, muxCode?: MuxCode): number

  /**
   * Renders the encoded or decoded firmware output as a video frame. Returns the TV receiver's lock state
   * (TV view), or null where no receiver is modelled (raw view).
   */
  drawFrame(
    ctx: FrameContext,
    layer: Exclude<SignalLayer, 'original'>,
    ports: PortStreams,
    pixels: Uint8ClampedArray | null,
    displayMode: DisplayMode,
    colorMode: ColorMode,
  ): ReceiverLock | null
}

/** TV receiver lock of a drawn frame: `vertical` = the field sync follows the standard. */
export type ReceiverLock = { vertical: boolean }
