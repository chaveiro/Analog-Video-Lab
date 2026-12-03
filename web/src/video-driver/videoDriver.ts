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
 * interface and registering it in `videoStandard.ts`; a firmware.json picks
 * it by name (`videoDriver`).
 *
 * The driver never sees MCU ports: the board layer (avr-emulator) turns port
 * writes into mux signal ids (`MUX`) through the board wiring, and asks the
 * driver for the board input signals it models (`comparator`, `digitalInput`).
 */

import type { SignalSupport } from '../lab/signals'

/** Mux signal id (a `MUX` value): which 4051 input the board's select lines pick, or a board-generated level. */
export type MuxCode = number
/**
 * Firmware 4051 mux timelines along a signal path, source first: `[]` is the source itself, `[a]` the output
 * of board a fed by the source, `[a, b]` the output of board b fed by board a. Typed arrays, built once per
 * snapshot in the firmware worker and passed on without per-event objects.
 */
export type SignalChain = readonly MuxTimeline[]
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

/**
 * 4051 input signals, by their board.json `mux.inputs[].signal` name, as the ids stored in mux timelines.
 * Board level, independent of the video standard and of the MCU port the select lines are on.
 * `open` is an unconnected channel (no board input): modelled as passing the input through.
 */
export const MUX = {
  video: 0,
  black: 1,
  invertedBurst: 2,
  invertedVideo: 3,
  sync: 4,
  /** A DC level set by the board (e.g. V5 / V6 X3, a 2-bit resistor DAC); its volts travel with the timeline. */
  levelDac: 5,
  open: 6,
  /**
   * Two board DAC levels alternated by a timer output (board driver `dac-phasor`: Timer1 OC1A / OC1B pick the
   * PORTD high or low nibble DAC every 2 cycles): the timeline's `pair` holds the second level, the period, the
   * fraction of it the first level lasts and where a period starts. Not a board.json mux input.
   */
  levelPair: 7,
} as const
export type MuxSignalName = Exclude<keyof typeof MUX, 'open' | 'levelPair'>
/** Mux signals a board may wire (board.json names). */
export const MUX_SIGNALS: readonly MuxSignalName[] = ['video', 'black', 'invertedBurst', 'invertedVideo', 'sync', 'levelDac']
export const isMuxSignal = (name: string): name is MuxSignalName => (MUX_SIGNALS as readonly string[]).includes(name)
/** A switch to a connected input: what makes a board output valid video. */
export const isConnectedMux = (code: MuxCode) => code !== MUX.open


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
 *   the first board, the previous board's output downstream):
 *   `sync` / `black` are fixed DC inputs, independent of the input; `levelDac` is the board DC level `level`;
 *   `invertedVideo` / `invertedBurst` take the inverting path, the input mirrored so black ↔ peak white;
 *   `video` (and open channels) pass the input unchanged.
 * - `applyMuxChain`: `muxOutput` for each stage in order (source side first).
 * With `out`, a changed sample is written into it (`out` may be `input`).
 */
export function createMuxChain(levels: MuxLevels, sample: SampleFactory, lineZone: (u: number) => LineZone) {
  /** Level name of a board DC level. */
  const dcLevel = (voltage: number): SignalLevel => voltage <= (levels.syncTip + levels.black) / 2 ? 'sync'
    : voltage <= levels.black ? 'black' : voltage >= levels.peakWhite ? 'peak-white' : 'active-video'

  function muxOutput(input: SignalSample, muxCode: MuxCode, level: number, u: number, out?: SignalSample): SignalSample {
    if (muxCode === MUX.sync) return sample('sync-tip', 'sync', levels.syncTip, out)
    if (muxCode === MUX.black) return sample(lineZone(u), 'black', levels.black, out)
    if (muxCode === MUX.levelDac) return sample(lineZone(u), dcLevel(level), level, out)
    if (!isInvertingPath(muxCode)) return input
    return sample(input.zone, INVERTED_LEVEL[input.level], levels.black + levels.peakWhite - input.voltage, out)
  }

  function applyMuxChain(input: SignalSample, codes: ArrayLike<MuxCode>, stageLevels: ArrayLike<number>, u: number, out?: SignalSample): SignalSample {
    let signal = input
    for (let index = 0; index < codes.length; index++) signal = muxOutput(signal, codes[index], stageLevels[index], u, out)
    return signal
  }

  return { muxOutput, applyMuxChain }
}

// --- Firmware mux-switch history ---------------------------------------------

/**
 * Mux switches of one board in a frame, sorted by position in the frame (driver cycles from line 1):
 * selected signal id and, for `levelDac`, its volts (0 otherwise). Boards that generate their own signal add:
 * - `pair`: per switch, for `levelPair`: the second level, the period (source cycles), the fraction of the period
 *   at the first level (`duties`) and the frame position where a period starts (`origins`); zeros otherwise;
 * - `clock`: the board's CPU clock (source cycles per CPU cycle and the frame position of a cycle start), which a
 *   receiver can sample the signal on;
 * - `generator`: the output never depends on the board's video input (it makes the whole composite);
 * - `seam`: the frame position where the snapshot ends (the frame is a circular buffer of the last frame of
 *   signal: just before the seam is the newest data, just after it the oldest).
 */
export type MuxTimeline = {
  at: Float64Array
  codes: Uint8Array
  levels: Float32Array
  pair?: { levels: Float32Array; periods: Float64Array; duties: Float32Array; origins: Float64Array }
  clock?: { period: number; origin: number }
  generator?: boolean
  seam?: number
}
export const EMPTY_TIMELINE: MuxTimeline = { at: new Float64Array(0), codes: new Uint8Array(0), levels: new Float32Array(0) }

/** Level of a `levelPair` switch `index` at frame position `cycle` (at or after the switch). */
export function pairLevelAt(timeline: MuxTimeline, index: number, cycle: number): number {
  const pair = timeline.pair
  const period = pair ? pair.periods[index] : 0
  if (!pair || !(period > 0)) return timeline.levels[index]
  const phase = (cycle - pair.origins[index]) / period
  return phase - Math.floor(phase) < pair.duties[index] ? timeline.levels[index] : pair.levels[index]
}

/** Index of the switch in force at (line, u): the last one at or before that point of the frame; -1 = no switch. */
export function timelineIndexAt({ at }: MuxTimeline, line: number, u: number, { lineCycles }: CycleGeometry): number {
  if (at.length === 0) return -1
  const target = (line - 1 + u) * lineCycles
  let low = 0
  let high = at.length - 1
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
  // Before the first switch of the frame the mux still holds the previous frame's last input.
  return found >= 0 ? found : at.length - 1
}

/** Mux codes and levels of every stage of a chain at (line, u), source side first; a `levelPair` stage reads as the
 *  board DC level it has at that instant (`levelDac`). */
export function chainMuxAt(chain: SignalChain, line: number, u: number, geometry: CycleGeometry): { codes: MuxCode[]; levels: number[] } {
  const codes: MuxCode[] = []
  const levels: number[] = []
  for (const timeline of chain) {
    const index = timelineIndexAt(timeline, line, u, geometry)
    const code = index < 0 ? MUX.video : timeline.codes[index]
    if (code === MUX.levelPair) {
      codes.push(MUX.levelDac)
      levels.push(pairLevelAt(timeline, index, (line - 1 + u) * geometry.lineCycles))
    } else {
      codes.push(code)
      levels.push(index < 0 ? 0 : timeline.levels[index])
    }
  }
  return { codes, levels }
}

/** A board input signal the driver derives from the composite at the board's video input (true = high). */
export type InputSlicer = (voltage: number) => boolean

export interface VideoStandardDriver {
  readonly name: string
  readonly formatLabel: string

  /** Total lines per frame (1-based line numbers). */
  readonly lines: number
  readonly frameRate: number
  readonly lineDurationUs: number
  /**
   * The shared source time axis, in "cycles": ticks per second, and per line / per frame. A board whose
   * MCU clock differs runs `cyclesPerSecond / clockHz` source cycles per CPU cycle.
   */
  readonly cyclesPerSecond: number
  readonly lineCycles: number
  readonly frameCycles: number

  readonly rasterWidth: number
  readonly rasterHeight: number
  /** Pixel aspect ratio (width : height) of a raster pixel. */
  readonly pixelAspect: readonly [number, number]
  /** Comparator threshold of the sync slicer, volts (high above it). */
  readonly syncSliceVoltage: number

  /** Board signals this driver handles (board.json pin and mux signal names). */
  readonly signals: Readonly<Record<string, SignalSupport>>

  /** Horizontal line timing, in line order. */
  readonly lineZones: readonly LineZoneSpan[]

  // Timing
  lineZone(u: number): LineZone
  lineZoneName(line: number, u: number): string

  // Voltage – the only voltage output of a driver. Scope traces and every
  // voltage readout use it, so a readout always equals the plotted trace.
  // `pixels`: RGBA source raster (rasterWidth × rasterHeight), null = mid grey.
  /** Signal at (line, u) at the end of `chain` (`[]` = the source). */
  signalAt(chain: SignalChain, line: number, u: number, pixels: Uint8ClampedArray | null): SignalSample

  // Source raster
  /** Normalized (0..1) source-raster point shown at (line, u), or null outside the picture. */
  rasterPosition(line: number, u: number): { x: number; y: number } | null
  /** Normalized (0..1) point of (line, u) on a TV screen in `displayMode` (raw: every line, the whole line;
   *  tv: picture lines, active video; without roll or line shifts), or null when that view does not show it. */
  screenPosition(line: number, u: number, displayMode: DisplayMode): { x: number; y: number } | null

  /**
   * Composite voltage at a board's video input (e.g. X1 pin 20: pin 20 of the input SCART connector X1) at a
   * source cycle: the source through the first `stages` mux stages (`codes` / `levels`, source side first).
   * Read by the firmware comparator on every `in ACSR`, so it must not allocate.
   */
  inputVoltageAtCycle(pixels: Uint8ClampedArray | null, cycle: number, codes: ArrayLike<MuxCode>, levels: ArrayLike<number>, stages: number): number

  /** Analog comparator on the board signals `plus` / `minus` (e.g. the sync slicer); null if not modelled. */
  comparator(plus: string, minus: string): InputSlicer | null
  /** Digital board input `signal` (e.g. an LM393 comparator output on a port pin); null if not modelled. */
  digitalInput(signal: string): InputSlicer | null

  /**
   * Renders the end of a firmware chain as a video frame. `key` names the screen (receiver state such as the
   * vertical roll is kept per key). Returns the TV receiver's lock state (TV view), or null where no receiver
   * is modelled (raw view).
   */
  drawFrame(
    ctx: FrameContext,
    chain: SignalChain,
    pixels: Uint8ClampedArray | null,
    displayMode: DisplayMode,
    colorMode: ColorMode,
    key: string,
  ): ReceiverLock | null
}

/** TV receiver lock of a drawn frame: `vertical` = the field sync follows the standard. */
export type ReceiverLock = { vertical: boolean }
