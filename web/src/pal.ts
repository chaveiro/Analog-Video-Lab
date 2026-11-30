import {
  EMPTY_TIMELINE,
  MUX,
  clamp,
  createLevelNamer,
  createMuxChain,
  framePosition,
  inRanges,
  isInvertingPath,
  layerMuxCodes,
  lineInSequence,
  timelineCodeAt,
  type ColorMode,
  type CycleGeometry,
  type DisplayMode,
  type FrameContext,
  type LineClass,
  type LineRange,
  type LineZone,
  type LineZoneSpan,
  type MuxCode,
  type PortStreams,
  type SignalLayer,
  type SignalLevel,
  type SignalSample,
  type VideoStandardDriver,
} from './videoDriver'

// ---------------------------------------------------------------------------
// PAL B/G parameters. Every PAL-specific number lives in this block.
// ---------------------------------------------------------------------------

const LINES = 625
const FRAME_RATE = 25
const LINE_US = 64
const HALF_LINE_US = LINE_US / 2
/** AT90S1200 runs at 10 MHz: one 64 µs line = 640 cycles. */
const CPU_CYCLES_PER_US = 10
const LINE_CYCLES = LINE_US * CPU_CYCLES_PER_US
const FRAME_CYCLES = LINE_CYCLES * LINES
const CYCLES: CycleGeometry = { lineCycles: LINE_CYCLES, frameCycles: FRAME_CYCLES }

const RASTER_WIDTH = 720
const RASTER_HEIGHT = 576
/** BT.601 625-line pixel aspect for a 16:9 picture on the 720×576 raster. */
const PIXEL_ASPECT = [64, 45] as const

/** Composite levels in volts (1 V p-p, no setup: black = blanking). */
const VOLTAGE = {
  syncTip: 0.0,
  blanking: 0.3,
  black: 0.3,
  peakWhite: 1.0,
  /** Burst swings ±150 mV around blanking (300 mV p-p). */
  burstAmplitude: 0.15,
} as const

/** Horizontal timing in µs, in line order (sums to LINE_US). */
const H_TIMING_US: readonly (readonly [LineZone, number])[] = [
  ['front-porch', 1.5],
  ['sync-tip', 4.7],
  ['breezeway', 0.6],
  ['color-burst', 2.5],
  ['back-porch', 1.6],
  ['active-video', 52.6],
  ['right-blanking', 0.5],
]

/** Vertical sync pulse widths in µs, repeating every half line from 0H. */
const EQUALIZING_PULSE_US = 2.35
const BROAD_PULSE_US = 27.3

/** Pre- and post-equalizing pulse sequences (`LineRange`: whole = full line, `.5` = from/to mid-line). */
const EQUALIZING_SEQUENCE: readonly LineRange[] = [[623.5, 625], [3.5, 5], [311, 313.5], [316, 318.5]]
/** Sequence of field-synchronizing (broad) pulses: lines 1, 2 + first half of 3; second half of 313 + lines 314, 315. */
const FIELD_SYNC_SEQUENCE: readonly LineRange[] = [[1, 3.5], [313.5, 315]]
/**
 * Colour-burst blanking (Bruch blanking, ITU-R BT.470): 9 lines per field without burst.
 * The window follows a 4-field cycle (field 1: 623–6, 2: 310–318, 3: 622–5, 4: 311–319);
 * a single 625-line frame models fields 1 and 2.
 */
const BURST_BLANKING: readonly LineRange[] = [[623, 625], [1, 6], [310, 318]]
const VBI_LINES: readonly LineRange[] = [[6, 22]]
/** Picture lines of field 1 and field 2: 288 each, interlaced into 576 raster rows. */
const FIELDS: readonly LineRange[] = [[23, 310], [336, 622]]

/** Source luminance classification thresholds. */
const PEAK_WHITE_THRESHOLD = 0.95
const BLACK_THRESHOLD = 0.05
/** Rec. 601 luma weights. */
const LUMA_R = 0.299
const LUMA_G = 0.587
const LUMA_B = 0.114
/** Mid grey used when no source raster is available. */
const DEFAULT_LUMINANCE = 0.46
/**
 * Visual subcarrier rate (rad per line). The real 4.43 MHz subcarrier
 * (283.75 cycles/line) would alias on the scope canvas.
 */
const SUBCARRIER_RAD_PER_LINE = 980
/** Strength of the visual hue error from PAL phase alternation / inverted burst. */
const CHROMA_ERROR_GAIN = 0.18
/** Sync slicer level: midway between sync tip and blanking (comparator threshold). */
const SYNC_SLICE_VOLTAGE = (VOLTAGE.syncTip + VOLTAGE.blanking) / 2

// ---------------------------------------------------------------------------
// Derived timing tables
// ---------------------------------------------------------------------------

const LINE_ZONES: readonly LineZoneSpan[] = (() => {
  let startUs = 0
  return H_TIMING_US.map(([zone, durationUs]) => {
    const span = { zone, start: startUs / LINE_US, end: (startUs + durationUs) / LINE_US }
    startUs += durationUs
    return span
  })
})()

const zoneSpan = (zone: LineZone) => LINE_ZONES.find((span) => span.zone === zone) as LineZoneSpan
const ACTIVE = zoneSpan('active-video')
/** 0H: leading edge of horizontal sync, in µs from line start. */
const H_SYNC_US = zoneSpan('sync-tip').start * LINE_US

// ---------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------

/** Half-line position of (line, u): `line` before 0H + 32 µs, `line + 0.5` after. */
function halfLinePosition(line: number, u: number): number {
  return u * LINE_US - H_SYNC_US >= HALF_LINE_US ? line + 0.5 : line
}

function lineClass(line: number): LineClass {
  return LINE_CLASSES[line] ?? classifyLine(line)
}

function classifyLine(line: number): LineClass {
  if (lineInSequence(line, EQUALIZING_SEQUENCE) || lineInSequence(line, FIELD_SYNC_SEQUENCE)) return 'field-sync'
  if (inRanges(line, VBI_LINES)) return 'vbi'
  if (inRanges(line, FIELDS)) return 'visible'
  return 'field-blanking'
}

const LAST_ZONE = LINE_ZONES[LINE_ZONES.length - 1].zone

function lineZone(u: number): LineZone {
  for (let index = 0; index < LINE_ZONES.length; index++) {
    const span = LINE_ZONES[index]
    if (u >= span.start && u < span.end) return span.zone
  }
  return LAST_ZONE
}

// Per-line / per-half-line lookups of the range tables above (the signal is evaluated per pixel).
const LINE_CLASSES: LineClass[] = []
const BURST_BLANKED = new Uint8Array(LINES + 2)
/** Indexed by `2 * line + half` (half = 1 from 0H + 32 µs). */
const EQUALIZING_HALF_LINES = new Uint8Array(2 * (LINES + 2))
const FIELD_SYNC_HALF_LINES = new Uint8Array(2 * (LINES + 2))
for (let line = 1; line <= LINES; line++) {
  LINE_CLASSES[line] = classifyLine(line)
  BURST_BLANKED[line] = inRanges(line, BURST_BLANKING) ? 1 : 0
  for (let half = 0; half < 2; half++) {
    EQUALIZING_HALF_LINES[2 * line + half] = inRanges(line + half / 2, EQUALIZING_SEQUENCE) ? 1 : 0
    FIELD_SYNC_HALF_LINES[2 * line + half] = inRanges(line + half / 2, FIELD_SYNC_SEQUENCE) ? 1 : 0
  }
}

/** True while the composite signal sits at sync tip (horizontal or vertical sync). */
function inSync(line: number, u: number): boolean {
  const half = 2 * line + (u * LINE_US - H_SYNC_US >= HALF_LINE_US ? 1 : 0)
  const equalizing = EQUALIZING_HALF_LINES[half] === 1
  if (!equalizing && FIELD_SYNC_HALF_LINES[half] !== 1) return lineZone(u) === 'sync-tip'
  const sinceSyncUs = u * LINE_US - H_SYNC_US
  if (sinceSyncUs < 0) return false
  return sinceSyncUs % HALF_LINE_US < (equalizing ? EQUALIZING_PULSE_US : BROAD_PULSE_US)
}

function lineZoneName(line: number, u: number): string {
  const position = halfLinePosition(line, u)
  if (inRanges(position, EQUALIZING_SEQUENCE)) return `Field Vertical Equalizing pulses`
  if (inRanges(position, FIELD_SYNC_SEQUENCE)) return `Field Vertical Synch pulses`
  const type = lineClass(line)
  if (type === 'visible') return 'Visible Image'
  if (type === 'vbi') return 'VBI Data'
  return lineZone(u).replaceAll('-', ' ')
}

function cyclePosition(cycle: number): { line: number; u: number } {
  return framePosition(cycle, CYCLES)
}

// ---------------------------------------------------------------------------
// Voltage – single source of truth for scope, frame raster and firmware input
// ---------------------------------------------------------------------------

const normalizeVoltage = (voltage: number) => clamp((voltage - VOLTAGE.syncTip) / (VOLTAGE.peakWhite - VOLTAGE.syncTip), 0, 1)

/** Named levels from VOLTAGE (burstAmplitude is a swing, not a level). */
const NAMED_LEVELS: readonly (readonly [SignalLevel, number])[] = [
  ['sync', VOLTAGE.syncTip],
  ['blanking', VOLTAGE.blanking],
  ['black', VOLTAGE.black],
  ['peak-white', VOLTAGE.peakWhite],
]
const levelName = createLevelNamer(NAMED_LEVELS)

/** Signal sample; the level name is added only where it is shown (`layerSignalAt`), not per pixel.
 *  With `out` the sample is written into it (frame rendering reuses one object per pixel). */
function sample(zone: LineZone, level: SignalLevel, voltage: number, out?: SignalSample): SignalSample {
  if (!out) return { zone, level, voltage, normalized: normalizeVoltage(voltage) }
  out.zone = zone
  out.level = level
  out.voltage = voltage
  out.normalized = normalizeVoltage(voltage)
  return out
}

/** Clean composite: the source CVBS on X1 pin 20 and 4051 input `MUX.video`. */
function cleanSignalAt(line: number, u: number, luminance: number, out?: SignalSample): SignalSample {
  if (inSync(line, u)) return sample('sync-tip', 'sync', VOLTAGE.syncTip, out)

  const zone = lineZone(u)
  const type = lineClass(line)
  if (type === 'field-sync') return sample(zone, 'blanking', VOLTAGE.blanking, out)

  if (zone === 'color-burst' && BURST_BLANKED[line] !== 1) {
    return sample(zone, 'burst', VOLTAGE.blanking + VOLTAGE.burstAmplitude * Math.sin(u * SUBCARRIER_RAD_PER_LINE), out)
  }
  if (zone !== 'active-video') return sample(zone, 'blanking', VOLTAGE.blanking, out)
  if (type !== 'visible') return sample(zone, 'black', VOLTAGE.black, out)

  const y = clamp(luminance, 0, 1)
  const level: SignalLevel = y >= PEAK_WHITE_THRESHOLD ? 'peak-white' : y <= BLACK_THRESHOLD ? 'black' : 'active-video'
  return sample(zone, level, VOLTAGE.black + y * (VOLTAGE.peakWhite - VOLTAGE.black), out)
}

/** 4051 stages (shared board behaviour) with PAL levels, samples and zones. */
const { muxOutput, applyMuxChain } = createMuxChain(VOLTAGE, sample, lineZone)

/** Encoder 4051 output for `muxCode` with the clean composite on its inputs. */
function signalAt(line: number, u: number, luminance = DEFAULT_LUMINANCE, muxCode: MuxCode = MUX.video): SignalSample {
  return muxOutput(cleanSignalAt(line, u, luminance), muxCode, u)
}

// ---------------------------------------------------------------------------
// Source raster (RGBA pixels, RASTER_WIDTH × RASTER_HEIGHT, loaded by sourceRaster.ts)
// ---------------------------------------------------------------------------

/** Raster row of a picture line; fields are interlaced (field 1 → even rows). */
function rasterRow(line: number): number | null {
  const row = RASTER_ROW_OF_LINE[line]
  return row === undefined ? computeRasterRow(line) : row < 0 ? null : row
}

function computeRasterRow(line: number): number | null {
  for (let field = 0; field < FIELDS.length; field++) {
    const [first, last] = FIELDS[field]
    if (line >= first && line <= last) return Math.min(RASTER_HEIGHT - 1, (line - first) * FIELDS.length + field)
  }
  return null
}

/** Raster row per line (-1: not a picture line). */
const RASTER_ROW_OF_LINE = Int16Array.from({ length: LINES + 1 }, (_, line) => computeRasterRow(line) ?? -1)

function rasterPosition(line: number, u: number): { x: number; y: number } | null {
  const row = rasterRow(line)
  if (row === null || lineZone(u) !== 'active-video') return null
  return { x: (u - ACTIVE.start) / (ACTIVE.end - ACTIVE.start), y: (row + 0.5) / RASTER_HEIGHT }
}

/** Byte offset of the raster pixel shown at (line, u), or null outside the picture. */
function pixelOffset(line: number, u: number): number | null {
  const row = rasterRow(line)
  if (row === null) return null
  const column = Math.round(clamp((u - ACTIVE.start) / (ACTIVE.end - ACTIVE.start), 0, 1) * (RASTER_WIDTH - 1))
  return (row * RASTER_WIDTH + column) * 4
}

function pixelLuminance(pixels: Uint8ClampedArray, line: number, u: number): number {
  const offset = pixelOffset(line, u)
  if (offset === null) return 0
  return (pixels[offset] * LUMA_R + pixels[offset + 1] * LUMA_G + pixels[offset + 2] * LUMA_B) / 255
}

function luminanceAt(pixels: Uint8ClampedArray | null, line: number, u: number): number {
  return pixels ? pixelLuminance(pixels, line, u) : DEFAULT_LUMINANCE
}

function sourceSampleAtCycle(pixels: Uint8ClampedArray | null, cycle: number, muxCode: MuxCode = MUX.video): SignalSample {
  const { line, u } = cyclePosition(cycle)
  return signalAt(line, u, luminanceAt(pixels, line, u), muxCode)
}

/** Clean PAL composite through the 4051 stages of `codes`. */
function chainSignal(line: number, u: number, luminance: number, codes: readonly MuxCode[], out?: SignalSample): SignalSample {
  return applyMuxChain(cleanSignalAt(line, u, luminance, out), codes, u, out)
}

/** Signal plotted on the scope for one layer; also the value every voltage readout shows. */
function layerSignalAt(
  layer: SignalLayer,
  line: number,
  u: number,
  pixels: Uint8ClampedArray | null,
  ports: PortStreams = {},
): SignalSample {
  const signal = chainSignal(line, u, luminanceAt(pixels, line, u), layerMuxCodes(layer, line, u, ports, CYCLES))
  return { ...signal, levelName: levelName(signal.level, signal.voltage) }
}

// ---------------------------------------------------------------------------
// Frame rendering
// ---------------------------------------------------------------------------

/** Line offset between the fields: field 2 line = field 1 line + 313 (e.g. 23 ↔ 336). */
const FIELD_OFFSET = FIELDS[1][0] - FIELDS[0][0]
/**
 * Interlaced position of a line: field 1 (lines 1–312) on even positions, field 2 (from line 313,
 * whose second half starts it) on odd positions, each below its field 1 partner.
 */
const interlacedPosition = (line: number) => (line <= LINES - FIELD_OFFSET ? 2 * line : 2 * (line - FIELD_OFFSET) + 1)

/**
 * Screen row → PAL line, both views interlaced. Raw view shows all lines (313, 1, 314, 2, …, 312, 625);
 * TV view shows the picture lines only.
 */
const RAW_ROWS = Array.from({ length: LINES }, (_, index) => index + 1).sort((a, b) => interlacedPosition(a) - interlacedPosition(b))
const TV_ROWS = RAW_ROWS.reduce<number[]>((rows, line) => {
  const row = rasterRow(line)
  if (row !== null) rows[row] = line
  return rows
}, [])

/** Display brightness 0..1: raw view plots voltage, TV view maps black..peak white. */
function displayLevel(voltage: number, tv: boolean): number {
  return tv ? clamp((voltage - VOLTAGE.black) / (VOLTAGE.peakWhite - VOLTAGE.black), 0, 1) : normalizeVoltage(voltage)
}

/**
 * Source colour after the mux chain, written into `out` (RGB 0..255): an odd number of inverting
 * stages inverts the picture, an odd number of `bi` stages flips the visual hue error.
 */
function pictureColor(pixels: Uint8ClampedArray | null, line: number, u: number, codes: readonly MuxCode[], tv: boolean, out: number[]): void {
  const offset = pixels ? pixelOffset(line, u) : null
  const grey = DEFAULT_LUMINANCE * 255
  const hasSource = pixels !== null && offset !== null
  const sr = hasSource ? pixels[offset] : grey
  const sg = hasSource ? pixels[offset + 1] : grey
  const sb = hasSource ? pixels[offset + 2] : grey
  let inversions = 0
  let burstInversions = 0
  for (let index = 0; index < codes.length; index++) {
    if (isInvertingPath(codes[index])) inversions++
    if (codes[index] === MUX.invertedBurst) burstInversions++
  }
  const inverted = inversions % 2 === 1
  const burstInverted = burstInversions % 2 === 1

  // Visual hue error: PAL alternates chroma phase per line, an inverted burst flips it.
  const alternation = (line & 1 ? 1 : -1) * Math.sin((u - ACTIVE.start) * SUBCARRIER_RAD_PER_LINE)
  const gain = (burstInverted ? -1 : 1) * CHROMA_ERROR_GAIN * alternation
  const red = sr + (sb - sr) * gain
  const green = sg + (sg - grey) * gain
  const blue = sb + (red - sb) * gain

  const shown = (channel: number) => {
    const y = clamp(channel / 255, 0, 1)
    return Math.round(displayLevel(VOLTAGE.black + (inverted ? 1 - y : y) * (VOLTAGE.peakWhite - VOLTAGE.black), tv) * 255)
  }
  out[0] = shown(red)
  out[1] = shown(green)
  out[2] = shown(blue)
}

function drawFrame(
  ctx: FrameContext,
  layer: Exclude<SignalLayer, 'original'>,
  ports: PortStreams,
  pixels: Uint8ClampedArray | null,
  displayMode: DisplayMode,
  colorMode: ColorMode,
) {
  const { width, height } = ctx.canvas
  const image = ctx.createImageData(width, height)
  const tv = displayMode === 'tv'
  const rows = tv ? TV_ROWS : RAW_ROWS
  const uStart = tv ? ACTIVE.start : 0
  const uSpan = tv ? ACTIVE.end - ACTIVE.start : 1
  const data = image.data
  // Mux timelines resolved once per frame; `codes` holds the chain of the current pixel.
  const timelines = [ports.encoder ?? EMPTY_TIMELINE, ...(layer === 'decoded' ? [ports.decoder ?? EMPTY_TIMELINE] : [])]
  const codes: MuxCode[] = timelines.map(() => MUX.video)
  const signal = sample('front-porch', 'blanking', VOLTAGE.blanking)
  const color = [0, 0, 0]

  for (let row = 0; row < rows.length; row++) {
    const line = rows[row]
    const y0 = Math.floor((row / rows.length) * height)
    const y1 = Math.min(height, Math.max(y0 + 1, Math.floor(((row + 1) / rows.length) * height)))
    const visible = lineClass(line) === 'visible'

    for (let x = 0; x < width; x++) {
      const u = uStart + (x / width) * uSpan
      for (let stage = 0; stage < timelines.length; stage++) codes[stage] = timelineCodeAt(timelines[stage], line, u, CYCLES)
      chainSignal(line, u, luminanceAt(pixels, line, u), codes, signal)
      let isPicture = colorMode === 'color' && signal.zone === 'active-video' && visible
      for (let index = 0; isPicture && index < codes.length; index++) isPicture = codes[index] !== MUX.black && codes[index] !== MUX.sync
      if (isPicture) {
        pictureColor(pixels, line, u, codes, tv, color)
      } else {
        color[0] = color[1] = color[2] = Math.round(displayLevel(signal.voltage, tv) * 255)
      }

      for (let y = y0; y < y1; y++) {
        const offset = (y * width + x) * 4
        data[offset] = color[0]
        data[offset + 1] = color[1]
        data[offset + 2] = color[2]
        data[offset + 3] = 255
      }
    }
  }

  ctx.putImageData(image, 0, 0)
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

export const palDriver: VideoStandardDriver = {
  name: 'PAL',
  formatLabel: `PAL ${LINES} / ${FRAME_RATE * 2}i · ${RASTER_WIDTH}×${RASTER_HEIGHT}`,
  lines: LINES,
  frameRate: FRAME_RATE,
  lineDurationUs: LINE_US,
  lineCycles: LINE_CYCLES,
  frameCycles: FRAME_CYCLES,
  rasterWidth: RASTER_WIDTH,
  rasterHeight: RASTER_HEIGHT,
  pixelAspect: PIXEL_ASPECT,
  syncSliceVoltage: SYNC_SLICE_VOLTAGE,
  lineZones: LINE_ZONES,
  lineZone,
  lineZoneName,
  layerSignalAt,
  rasterPosition,
  sourceSampleAtCycle,
  drawFrame,
}

