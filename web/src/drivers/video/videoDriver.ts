/**
 * Video driver contract.
 *
 * A driver owns every standard-specific number (line count, line timing, field sync pattern, voltage levels, raster
 * geometry) and is the only code that turns source pixels and board outputs into signals and pictures. It never
 * loads media: the app samples the source (`videoSource.ts` player, files converted by `media.ts`, still images such
 * as test cards via `sourceRaster.ts`) at the driver's raster geometry, and hands it over as RGBA pixels. The scope,
 * the TV screens and the boards' inputs talk only to a driver; a board.json picks it by name (`videoDriver`, the
 *  registry in `videoDrivers.ts`). Composite standards (PAL, NTSC) are data for `composite/compositeDriver.ts`; AVGA
 *  is a non-composite RGB monitor with dynamically detected sync timing.
 *
 * The driver never sees MCU ports: board drivers turn port writes into output codes (`drivers/board/boardOutput.ts`),
 * recorded as output timelines (`drivers/board/outputTimeline.ts`), and make the board inputs (comparators) from the
 * voltage a composite driver gives at the board's video input (`composite.inputVoltageAtCycle`) against its `levels`.
 */

import type { OutputCode, VideoLevels } from '../board/boardOutput'
import type { OutputChain } from '../board/outputTimeline'

export type DisplayMode = 'raw' | 'tv'
export type ColorMode = 'bw' | 'color'
/** How a TV screen decodes a signal a board generates (a chain with a generator stage): `model`, the digital model
 *  (syncs read from the boards' outputs, each span one exact colour: fast, no analog artefacts), or `exact`, the
 *  standard's sampled composite receiver (what a real TV shows, artefacts included). Other chains ignore it. */
export type TvDecoding = 'model' | 'exact'
/** 2D context a frame is drawn on: a page canvas or an OffscreenCanvas in a render worker. */
export type FrameContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** How the source's composite is made: the lab's signal `model` (picture luminance, real-standard model burst), or
 *  the standard's encoder in colour or black and white (a `ColorMode`). */
export type SourceSignal = 'model' | ColorMode

/** The source at the boards' video inputs: the raster for the signal model (`pixels`; null: no source, mid grey), or
 *  one frame of the standard encoder's composite (`encoded`, from `CompositeSignalModel.encode`), which wins. */
export type SourceInput = { readonly pixels: Uint8ClampedArray | null; readonly encoded: Float32Array | null }
/** No source: the signal model's mid grey. */
export const NO_SOURCE: SourceInput = { pixels: null, encoded: null }

/** What kind of line it is (the vertical position in the frame). */
export type LineClass = 'field-sync' | 'vbi' | 'visible' | 'field-blanking'
/** Where a point sits within a line (coloured on the scope). */
export type LineZone = 'front-porch' | 'sync-tip' | 'breezeway' | 'color-burst' | 'back-porch' | 'active-video' | 'right-blanking'
/** What the composite signal is doing at that point. */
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

  /** The composite signal model (scope, board video inputs); absent for standards without one (e.g. VGA). */
  readonly composite?: CompositeSignalModel
  /** A composite standard whose signal a PAL-compatible output of this one can be seen as: its scope, raw view and TV
   *  screens (AVGA's PAL-timed images as PAL luma). */
  readonly compositeView?: CompositeVideoDriver

  // Source raster
  /** Normalized (0..1) source-raster point shown at (line, u), or null outside the picture. */
  rasterPosition(line: number, u: number): { x: number; y: number } | null
  /** Normalized (0..1) point of (line, u) on a TV screen in `displayMode` (raw: every line, the whole line;
   *  tv: picture lines, active video; without roll or line shifts), or null when that view does not show it. */
  screenPosition(line: number, u: number, displayMode: DisplayMode): { x: number; y: number } | null

  /**
   * Renders the end of a firmware chain as a video frame. `key` names the screen (receiver state such as the
   * vertical roll is kept per key). A source made by the standard's encoder (`source.encoded`, sent by the page's
   * source encoder) is decoded from that composite, through the chain's stages, as a TV fed by the encoder shows it.
   * A chain whose signal a board generates is decoded as `decoding` says (default `exact`).
   * Returns the TV receiver's lock state (TV view), or null where no receiver is modelled (raw view).
   */
  drawFrame(
    ctx: FrameContext,
    chain: OutputChain,
    source: SourceInput,
    displayMode: DisplayMode,
    colorMode: ColorMode,
    key: string,
    decoding?: TvDecoding,
  ): ReceiverLock | null
}

/** The signal of a composite standard (PAL, NTSC) as voltages: the scope's traces and zones, the boards' video inputs. */
export interface CompositeSignalModel {
  /** The standard's levels: board stages and board inputs (comparators) refer to them. */
  readonly levels: VideoLevels

  /** Horizontal line timing, in line order. */
  readonly lineZones: readonly LineZoneSpan[]

  // Timing
  lineZone(u: number): LineZone
  lineZoneName(line: number, u: number): string

  // Voltage – the only voltage output of a driver. Scope traces and every
  // voltage readout use it, so a readout always equals the plotted trace.
  // `pixels`: RGBA source raster (rasterWidth × rasterHeight), null = mid grey.
  /** Signal at (line, u) at the end of `chain` (`[]` = the source), the source made as `source` says (the encoder's
   *  plain samples: the sample period holding that time); with `foreign`, by another standard's encoder
   *  (`foreignSource.ts`). */
  signalAt(chain: OutputChain, line: number, u: number, pixels: Uint8ClampedArray | null, source: SourceSignal, foreign?: ForeignSource): SignalSample

  /**
   * Composite voltage at a board's video input (e.g. X1 pin 20: pin 20 of the input SCART connector X1) at a
   * source cycle: the source through the first `stages` board output stages (`codes` / `levels`, source side first).
   * Read by the firmware comparator on every `in ACSR`, so it must not allocate.
   */
  inputVoltageAtCycle(source: SourceInput, cycle: number, codes: ArrayLike<OutputCode>, levels: ArrayLike<number>, stages: number): number

  /** One frame of the standard encoder's composite of `pixels` (`SourceInput.encoded`): a new array. */
  encode(pixels: Uint8ClampedArray | null, colorMode: ColorMode): Float32Array
  /** Samples in an encoded frame (its 4 fsc grid: PAL 709 375, NTSC 477 750). */
  readonly samplesPerFrame: number
  /** Sample `index` of the encoded frame of `pixels`, without encoding the frame (equal to `encode`'s). */
  encodedSample(pixels: Uint8ClampedArray | null, colorMode: ColorMode, index: number): number
}

/** A source made by another standard's encoder (`from`), as this standard's boards, screens and scope take it:
 *  `ratio` = `from` samples per sample of this standard's frame (`foreignSource.ts`). */
export type ForeignSource = { readonly from: CompositeSignalModel; readonly ratio: number }

/** A driver with a composite signal model. */
export type CompositeVideoDriver = VideoStandardDriver & { readonly composite: CompositeSignalModel }

export const isCompositeDriver = (driver: VideoStandardDriver): driver is CompositeVideoDriver => driver.composite !== undefined

/** TV receiver lock of a drawn frame: `vertical` = the field sync holds the picture; `notes` = where the signal departs
 *  from the standard's tolerances (empty: standard); `format` = the mode a monitor detected (replaces the driver's label);
 *  `compositeView` = the signal is also usable as composite (the Raw / TV toggle of a driver with a `compositeView`). */
export type ReceiverLock = { vertical: boolean; notes: readonly string[]; format?: string; compositeView?: boolean }

/** A video driver a board.json may name that is not written yet: boards naming it cannot load. */
export type PlannedVideoDriver = { readonly description: string }
