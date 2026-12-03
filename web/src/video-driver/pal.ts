import {
  MUX,
  chainMuxAt,
  clamp,
  createLevelNamer,
  createMuxChain,
  inRanges,
  isInvertingPath,
  lineInSequence,
  type ColorMode,
  type CycleGeometry,
  type DisplayMode,
  type FrameContext,
  type InputSlicer,
  type LineClass,
  type LineRange,
  type LineZone,
  type LineZoneSpan,
  type MuxCode,
  type MuxTimeline,
  type ReceiverLock,
  type SignalChain,
  type SignalLevel,
  type SignalSample,
  type VideoStandardDriver,
} from './videoDriver'
import type { SignalSupport } from '../lab/signals'
import { createPalReceiver, lastGeneratorStage } from './palReceiver'

// ---------------------------------------------------------------------------
// PAL B/G parameters. Every PAL-specific number lives in this block.
// ---------------------------------------------------------------------------

const LINES = 625
const FRAME_RATE = 25
const LINE_US = 64
const HALF_LINE_US = LINE_US / 2
/** Source time axis: 10 cycles per µs (a 10 MHz MCU clock runs one CPU cycle per source cycle); a 64 µs line = 640 cycles. */
const CPU_CYCLES_PER_US = 10
const CYCLES_PER_SECOND = CPU_CYCLES_PER_US * 1_000_000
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
/** The real subcarrier: 283.75 periods per line (4.43361875 MHz without the 25 Hz offset), for the composite
 *  receiver of generator boards. */
const SUBCARRIER_PER_LINE = 283.75
/** Strength of the visual hue error from PAL phase alternation / inverted burst. */
const CHROMA_ERROR_GAIN = 0.18
/** Sync slicer level: midway between sync tip and blanking (comparator threshold). */
const SYNC_SLICE_VOLTAGE = (VOLTAGE.syncTip + VOLTAGE.blanking) / 2
/** White level comparator (V5 / V6 LM393 `whiteLevel`): high above 90 % of black → peak white (emulator value). */
const WHITE_LEVEL_VOLTAGE = VOLTAGE.black + 0.9 * (VOLTAGE.peakWhite - VOLTAGE.black)

/**
 * TV view receiver model: accepted sync pulse widths in µs (PAL 4.7 / 2.35 / 27.3 µs plus receiver tolerance;
 * the CV11 decoder regenerates 3.1 µs equalizing pulses).
 * The firmware output must carry these at the standard half-line positions, otherwise the picture drifts.
 */
const PULSE_WIDTHS_US: readonly (readonly [PulseClass, number, number])[] = [
  ['equalizing', 1.8, 3.4],
  ['h', 4.0, 5.4],
  ['broad', 25.5, 29.0],
]
/** A leading edge must lie within this of where the receiver expects it (after its line phase). */
const EDGE_TOLERANCE_US = 1
/** Window around 0H searched for the receiver's line phase: a constant H offset only moves the picture. */
const PHASE_SEARCH_US = 8
/** Pulses shorter than this are glitches for the phase search. */
const MIN_PHASE_PULSE_US = 1.5
/** Vertical hold lost: the picture rolls at a random speed in this range (raw rows per second). */
const ROLL_SPEED_ROWS_PER_S = [500, 3000] as const
/** Horizontal hold lost: random walk of the line position, per line, and its limit (µs). */
const H_DRIFT_STEP_US = 1.2
const H_DRIFT_MAX_US = 12
/** Fraction of the line offset kept on each line with a good sync (flywheel recapture). */
const H_RECAPTURE = 0.6
/** A recaptured offset below this (about a tenth of a TV pixel) is zero: the line uses the cached column tables
 *  again instead of recomputing them (the geometric recapture never reaches 0 by itself). */
const H_LOCKED_US = 0.005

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

/** Signal sample; the level name is added only where it is shown (`signalAt`), not per pixel.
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
const { applyMuxChain } = createMuxChain(VOLTAGE, sample, lineZone)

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

/**
 * Board video input voltage at a source cycle through `stages` 4051 stages (`applyMuxChain` of `cleanSignalAt`),
 * without allocating: the firmware comparator reads it on every `in ACSR`. The last DC stage (sync, black,
 * board level) fixes the voltage, inverting stages after it mirror it; without one the clean composite is used.
 */
function inputVoltageAtCycle(pixels: Uint8ClampedArray | null, cycle: number, codes: ArrayLike<MuxCode>, levels: ArrayLike<number>, stages: number): number {
  let start = 0
  let voltage = 0
  for (let stage = stages - 1; stage >= 0 && start === 0; stage--) {
    const code = codes[stage]
    if (code === MUX.sync) voltage = VOLTAGE.syncTip
    else if (code === MUX.black) voltage = VOLTAGE.black
    else if (code === MUX.levelDac) voltage = levels[stage]
    else continue
    start = stage + 1
  }
  if (start === 0) voltage = cleanVoltageAtCycle(pixels, cycle)
  for (let stage = start; stage < stages; stage++) {
    if (isInvertingPath(codes[stage])) voltage = VOLTAGE.black + VOLTAGE.peakWhite - voltage
  }
  return voltage
}

/** Clean composite (`cleanSignalAt`) at a source cycle, without allocating. */
function cleanVoltageAtCycle(pixels: Uint8ClampedArray | null, cycle: number): number {
  const frameCycle = ((cycle % FRAME_CYCLES) + FRAME_CYCLES) % FRAME_CYCLES
  const line = Math.floor(frameCycle / LINE_CYCLES) + 1
  const u = (frameCycle % LINE_CYCLES) / LINE_CYCLES
  let voltage: number
  if (inSync(line, u)) voltage = VOLTAGE.syncTip
  else {
    const zone = lineZone(u)
    const type = lineClass(line)
    if (type === 'field-sync') voltage = VOLTAGE.blanking
    else if (zone === 'color-burst' && BURST_BLANKED[line] !== 1) voltage = VOLTAGE.blanking + VOLTAGE.burstAmplitude * Math.sin(u * SUBCARRIER_RAD_PER_LINE)
    else if (zone !== 'active-video') voltage = VOLTAGE.blanking
    else if (type !== 'visible') voltage = VOLTAGE.black
    else voltage = VOLTAGE.black + clamp(luminanceAt(pixels, line, u), 0, 1) * (VOLTAGE.peakWhite - VOLTAGE.black)
  }
  return voltage
}

/** Signal plotted on the scope for a chain; also the value every voltage readout shows. */
function signalAt(chain: SignalChain, line: number, u: number, pixels: Uint8ClampedArray | null): SignalSample {
  const { codes, levels } = chainMuxAt(chain, line, u, CYCLES)
  const signal = applyMuxChain(cleanSignalAt(line, u, luminanceAt(pixels, line, u)), codes, levels, u)
  return { ...signal, levelName: levelName(signal.level, signal.voltage) }
}

// ---------------------------------------------------------------------------
// Board inputs derived from the composite
// ---------------------------------------------------------------------------

const aboveSyncSlice: InputSlicer = (voltage) => voltage >= SYNC_SLICE_VOLTAGE
const aboveWhiteLevel: InputSlicer = (voltage) => voltage >= WHITE_LEVEL_VOLTAGE

/** Sync slicer on the comparator pair: high while the composite is above the slice level, low during sync. */
function comparator(plus: string, minus: string): InputSlicer | null {
  return plus === 'syncComparatorPlus' && minus === 'syncComparatorMinus' ? aboveSyncSlice : null
}

/** LM393 comparator outputs on port pins (V5 / V6); polarity and threshold are emulator choices. */
function digitalInput(signal: string): InputSlicer | null {
  if (signal === 'syncLine') return aboveSyncSlice
  if (signal === 'whiteLevel') return aboveWhiteLevel
  return null
}

/** Board signals the PAL driver handles. */
const SIGNALS: Record<string, SignalSupport> = {
  video: { role: 'mux input', note: 'video as received' },
  black: { role: 'mux input', note: 'black level' },
  invertedBurst: { role: 'mux input', note: 'inverting path (inverted burst)' },
  invertedVideo: { role: 'mux input', note: 'inverting path (black ↔ peak white)' },
  sync: { role: 'mux input', note: 'sync tip level' },
  levelDac: { role: 'mux input', note: 'board DC level (board.json mux input `dac`)' },
  syncComparatorPlus: { role: 'comparator', note: 'sync slicer, comparator + (high above the slice level)' },
  syncComparatorMinus: { role: 'comparator', note: 'sync slicer, comparator − (slice level)' },
  syncLine: { role: 'digital input', note: 'sync comparator: high above the slice level' },
  whiteLevel: { role: 'digital input', note: 'white comparator: high above 90 % white' },
  clamp: { role: 'output', note: 'clamp pulse; observed, the clamps are ideal' },
  dataWindow: { role: 'output', note: 'data window; observed only' },
  scartSwitch: { role: 'output', note: 'SCART switching; observed only' },
  vcxoLocked: { role: 'output', note: 'lock indicator; observed only' },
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
/** Raw-row index of each TV row: a rolling picture moves through all 625 rows (VBI as the black bar). */
const TV_RAW_INDEX = TV_ROWS.map((line) => RAW_ROWS.indexOf(line))
/** Screen row of each line in raw / TV view (-1: not shown). */
const RAW_ROW_OF_LINE = Int16Array.from({ length: LINES + 1 }, (_, line) => RAW_ROWS.indexOf(line))
const TV_ROW_OF_LINE = Int16Array.from({ length: LINES + 1 }, (_, line) => TV_ROWS.indexOf(line))

/** Point of (line, u) on a screen canvas, as `drawFrame` lays the view out (rows evenly over the height). */
function screenPosition(line: number, u: number, displayMode: DisplayMode): { x: number; y: number } | null {
  const tv = displayMode === 'tv'
  const row = (tv ? TV_ROW_OF_LINE : RAW_ROW_OF_LINE)[line] ?? -1
  if (row < 0) return null
  const x = tv ? (u - ACTIVE.start) / (ACTIVE.end - ACTIVE.start) : u
  if (x < 0 || x > 1) return null
  return { x, y: (row + 0.5) / (tv ? TV_ROWS : RAW_ROWS).length }
}

// ---------------------------------------------------------------------------
// TV view sync check: H and V sync must follow PAL, otherwise the picture drifts
// ---------------------------------------------------------------------------

type PulseClass = 'none' | 'other' | 'h' | 'equalizing' | 'broad'
/** Result of the sync check of one frame: vertical hold, and per line the horizontal hold (`LINE_LOST` /
 *  `LINE_LOCKED` / `LINE_DISPLACED`) and, for displaced lines, the sync's offset from where it was expected (µs). */
type SyncLock = { vertical: boolean; lines: Uint8Array; offsets: Float32Array }
const LINE_LOST = 0
const LINE_LOCKED = 1
/** A standard line sync, but not on time: the receiver's horizontal AFC follows it (e.g. blocks of early syncs). */
const LINE_DISPLACED = 2

const H_SYNC_CYCLES = H_SYNC_US * CPU_CYCLES_PER_US
const HALF_LINE_CYCLES = LINE_CYCLES / 2
const usToCycles = (us: number) => Math.round(us * CPU_CYCLES_PER_US)

/** Clean composite sync tips, one byte per CPU cycle (1 = sync); built on first use. */
let cleanSyncMap: Uint8Array | null = null

function cleanSync(): Uint8Array {
  if (cleanSyncMap) return cleanSyncMap
  cleanSyncMap = new Uint8Array(FRAME_CYCLES)
  for (let cycle = 0; cycle < FRAME_CYCLES; cycle++) {
    const line = Math.floor(cycle / LINE_CYCLES)
    cleanSyncMap[cycle] = inSync(line + 1, (cycle - line * LINE_CYCLES) / LINE_CYCLES) ? 1 : 0
  }
  return cleanSyncMap
}

/**
 * Sync-tip map of a layer for one frame, one byte per CPU cycle (1 = at sync level). Each stage's mux
 * code holds over whole cycle ranges, so they are applied as range fills on the clean map: levels are
 * 0 above the slice, 1 sync tip, 2 mirrored sync tip (above peak white, back to sync if mirrored again).
 */
function syncMap(timelines: readonly MuxTimeline[]): Uint8Array {
  const map = cleanSync().slice()
  for (const { at, codes, levels } of timelines) {
    // Code i holds the cycles from ceil(at[i]) to before ceil(at[i + 1]); before the first write
    // PORTD still holds the previous frame's last code.
    for (let index = -1; index < codes.length; index++) {
      const current = index < 0 ? codes.length - 1 : index
      const code = codes[current] ?? MUX.video
      const from = index < 0 ? 0 : Math.ceil(at[index])
      const to = index + 1 < codes.length ? Math.ceil(at[index + 1]) : FRAME_CYCLES
      if (to <= from) continue
      if (code === MUX.sync) map.fill(1, from, to)
      else if (code === MUX.black) map.fill(0, from, to)
      else if (code === MUX.levelDac) map.fill(levels[current] < SYNC_SLICE_VOLTAGE ? 1 : 0, from, to)
      else if (isInvertingPath(code)) for (let cycle = from; cycle < to; cycle++) if (map[cycle]) map[cycle] = 3 - map[cycle]
    }
  }
  for (let cycle = 0; cycle < FRAME_CYCLES; cycle++) if (map[cycle] === 2) map[cycle] = 0
  return map
}

const syncAt = (map: Uint8Array, cycle: number) => map[((cycle % FRAME_CYCLES) + FRAME_CYCLES) % FRAME_CYCLES]

/** First pulse of at least `minCycles` whose leading edge lies in [from, to]: edge and width in cycles. */
function findPulse(map: Uint8Array, from: number, to: number, minCycles = 1): { edge: number; width: number } | null {
  for (let cycle = Math.round(from); cycle <= to; cycle++) {
    if (!syncAt(map, cycle) || syncAt(map, cycle - 1)) continue
    let width = 1
    while (width < LINE_CYCLES && syncAt(map, cycle + width)) width++
    if (width >= minCycles) return { edge: cycle, width }
  }
  return null
}

function pulseClass(widthCycles: number): PulseClass {
  const widthUs = widthCycles / CPU_CYCLES_PER_US
  return PULSE_WIDTHS_US.find(([, min, max]) => widthUs >= min && widthUs <= max)?.[0] ?? 'other'
}

/** PAL pulse expected at the 0H (+ half a line) of `line`. */
function expectedPulse(line: number, half: number): PulseClass {
  if (FIELD_SYNC_HALF_LINES[2 * line + half]) return 'broad'
  if (EQUALIZING_HALF_LINES[2 * line + half]) return 'equalizing'
  return half === 0 ? 'h' : 'none'
}

/**
 * Receiver sync check of a layer's frame. The line phase is the median leading-edge offset from 0H
 * (a constant offset only moves the picture). Horizontal hold per line: a pulse edge on time and, on
 * picture lines, a 4.7 µs line sync; a line sync of that width elsewhere in the phase search window is
 * followed instead (displaced line). Vertical hold: every equalizing and broad pulse of both fields
 * on time and of the right width.
 */
function checkSync(timelines: readonly MuxTimeline[]): SyncLock {
  const map = syncMap(timelines)
  const lines = new Uint8Array(LINES + 1)
  const offsets = new Float32Array(LINES + 1)
  const search = usToCycles(PHASE_SEARCH_US)
  const offsetList: number[] = []
  for (let line = 1; line <= LINES; line++) {
    const zeroH = (line - 1) * LINE_CYCLES + H_SYNC_CYCLES
    const pulse = findPulse(map, zeroH - search, zeroH + search, usToCycles(MIN_PHASE_PULSE_US))
    if (pulse) offsetList.push(pulse.edge - zeroH)
  }
  if (offsetList.length < LINES / 2) return { vertical: false, lines, offsets }
  const phase = offsetList.sort((a, b) => a - b)[offsetList.length >> 1]

  const tolerance = usToCycles(EDGE_TOLERANCE_US)
  let vertical = true
  for (let line = 1; line <= LINES; line++) {
    for (let half = 0; half < 2; half++) {
      const expected = expectedPulse(line, half)
      if (expected === 'none') continue
      const edge = (line - 1) * LINE_CYCLES + H_SYNC_CYCLES + half * HALF_LINE_CYCLES + phase
      const pulse = findPulse(map, edge - tolerance, edge + tolerance)
      const found = pulse ? pulseClass(pulse.width) : 'none'
      if (expected !== 'h' && found !== expected) vertical = false
      if (half !== 0) continue
      if (expected === 'h' ? found === 'h' : found !== 'none' && found !== 'other') lines[line] = LINE_LOCKED
      else if (expected === 'h') {
        const displaced = findPulse(map, edge - search, edge + search, usToCycles(MIN_PHASE_PULSE_US))
        if (displaced && pulseClass(displaced.width) === 'h') {
          lines[line] = LINE_DISPLACED
          offsets[line] = (displaced.edge - edge) / CPU_CYCLES_PER_US
        }
      }
    }
  }
  return { vertical, lines, offsets }
}

/** Last sync check per screen: redraws of the same firmware frame (view changes) reuse it. */
const syncChecks = new Map<string, { timelines: readonly MuxTimeline[]; lock: SyncLock }>()

function chainSync(key: string, timelines: readonly MuxTimeline[]): SyncLock {
  const cached = syncChecks.get(key)
  if (cached && cached.timelines.length === timelines.length && cached.timelines.every((timeline, index) => timeline === timelines[index])) return cached.lock
  const lock = checkSync(timelines)
  syncChecks.set(key, { timelines, lock })
  return lock
}

/** Vertical hold per screen: roll position (raw rows) and speed of the free-running vertical oscillator. */
const verticalHold = new Map<string, { roll: number; speed: number; time: number }>()

/** Rows the picture is rolled by: 0 while V sync is standard, else a random drift that keeps rolling. */
function verticalRoll(key: string, locked: boolean): number {
  const now = performance.now()
  const hold = verticalHold.get(key) ?? { roll: 0, speed: 0, time: now }
  const seconds = Math.min(0.2, (now - hold.time) / 1000)
  hold.time = now
  if (locked) {
    hold.roll = 0
    hold.speed = 0
  } else {
    const [min, max] = ROLL_SPEED_ROWS_PER_S
    if (hold.speed === 0) hold.speed = (Math.random() < 0.5 ? -1 : 1) * (min + Math.random() * (max - min))
    // The free-running oscillator wanders a little from frame to frame.
    hold.speed = Math.sign(hold.speed) * clamp(Math.abs(hold.speed) * (1 + (Math.random() - 0.5) * 0.1), min, max)
    hold.roll = (((hold.roll + hold.speed * seconds) % LINES) + LINES) % LINES
  }
  verticalHold.set(key, hold)
  return Math.floor(hold.roll)
}

/** Line shift (line fraction) per line: the horizontal AFC pulls the line position towards its sync (0 on time,
 *  the measured offset on a displaced line) by `H_RECAPTURE` per line; a line without a usable sync random-walks. */
function horizontalDrift(lock: SyncLock): Float32Array {
  const { lines, offsets } = lock
  const shift = new Float32Array(LINES + 1)
  let driftUs = 0
  for (let line = 1; line <= LINES; line++) {
    if (lines[line] === LINE_LOST) driftUs = clamp(driftUs + (Math.random() * 2 - 1) * H_DRIFT_STEP_US, -H_DRIFT_MAX_US, H_DRIFT_MAX_US)
    else {
      const target = lines[line] === LINE_DISPLACED ? offsets[line] : 0
      const error = (driftUs - target) * H_RECAPTURE
      driftUs = Math.abs(error) < H_LOCKED_US ? target : target + error
    }
    shift[line] = driftUs / LINE_US
  }
  return shift
}

/** Display brightness 0..1: raw view plots voltage, TV view maps black..peak white. */
function displayLevel(voltage: number, tv: boolean): number {
  return tv ? clamp((voltage - VOLTAGE.black) / (VOLTAGE.peakWhite - VOLTAGE.black), 0, 1) : normalizeVoltage(voltage)
}

/** Raw view: display level of the picture range (black..peak white) on the sync tip..peak white scale. */
const RAW_BLACK_LEVEL = (VOLTAGE.black - VOLTAGE.syncTip) / (VOLTAGE.peakWhite - VOLTAGE.syncTip)
const RAW_PICTURE_SPAN = (VOLTAGE.peakWhite - VOLTAGE.black) / (VOLTAGE.peakWhite - VOLTAGE.syncTip)

/** Shown value (0..255) of a source colour channel after the chain, inverted by an odd number of inverting stages
 *  (`displayLevel` of the picture voltage, folded into constants: it runs three times per picture pixel). */
function shownChannel(channel: number, inverted: boolean, tv: boolean): number {
  let y = channel < 0 ? 0 : channel > 255 ? 255 : channel
  if (inverted) y = 255 - y
  // (v + 0.5) | 0 = Math.round(v) for v >= 0.
  return (tv ? y + 0.5 : RAW_BLACK_255 + y * RAW_PICTURE_SPAN + 0.5) | 0
}
const RAW_BLACK_255 = RAW_BLACK_LEVEL * 255

// --- Frame renderer ----------------------------------------------------------
// Per-pixel work only uses per-column tables (u and everything derived from it), per-row values and
// one mux code per stage read through a cursor that only moves forward along the line.

const ZONE_INDEX = new Map(LINE_ZONES.map((span, index) => [span.zone, index]))
const SYNC_TIP_ZONE = ZONE_INDEX.get('sync-tip') as number
const BURST_ZONE = ZONE_INDEX.get('color-burst') as number
const ACTIVE_ZONE = ZONE_INDEX.get('active-video') as number
const ACTIVE_SPAN = ACTIVE.end - ACTIVE.start
const GREY = DEFAULT_LUMINANCE * 255
/** Opaque black, RGBA bytes as one little-endian 32-bit word. */
const OPAQUE = 0xff000000

/** Column tables of a frame row: `u` and the values the signal model derives from it. */
type Columns = {
  u: Float64Array
  /** Index into LINE_ZONES. */
  zone: Uint8Array
  /** µs from 0H (`inSync`). */
  sinceSync: Float64Array
  /** Visual subcarrier in the burst and in the picture (hue error). */
  burst: Float64Array
  chroma: Float64Array
  /** Source raster column. */
  pixel: Int32Array
}

function createColumns(width: number): Columns {
  return {
    u: new Float64Array(width), zone: new Uint8Array(width), sinceSync: new Float64Array(width),
    burst: new Float64Array(width), chroma: new Float64Array(width), pixel: new Int32Array(width),
  }
}

function zoneIndex(u: number): number {
  for (let index = 0; index < LINE_ZONES.length; index++) if (u >= LINE_ZONES[index].start && u < LINE_ZONES[index].end) return index
  return LINE_ZONES.length - 1
}

/** Fill `columns`: column x at u = uStart + x / width · uSpan, wrapped into the line. */
function fillColumns(columns: Columns, uStart: number, uSpan: number) {
  const width = columns.u.length
  for (let x = 0; x < width; x++) {
    let u = uStart + (x / width) * uSpan
    if (u >= 1 || u < 0) u = ((u % 1) + 1) % 1
    columns.u[x] = u
    columns.zone[x] = zoneIndex(u)
    columns.sinceSync[x] = u * LINE_US - H_SYNC_US
    columns.burst[x] = Math.sin(u * SUBCARRIER_RAD_PER_LINE)
    columns.chroma[x] = Math.sin((u - ACTIVE.start) * SUBCARRIER_RAD_PER_LINE)
    columns.pixel[x] = Math.round(clamp((u - ACTIVE.start) / ACTIVE_SPAN, 0, 1) * (RASTER_WIDTH - 1))
  }
}

/** Unshifted column tables per canvas width and view (they never change). */
const columnCache = new Map<string, Columns>()

function viewColumns(width: number, uStart: number, uSpan: number): Columns {
  const key = `${width}:${uStart}:${uSpan}`
  let columns = columnCache.get(key)
  if (!columns) {
    columns = createColumns(width)
    fillColumns(columns, uStart, uSpan)
    columnCache.set(key, columns)
  }
  return columns
}

/**
 * Rows moved by a lost H sync (`horizontalDrift`): the whole line in the view's column steps, `perLine` columns,
 * plus `width` more so any shifted row is one contiguous window of it (`shiftedRow`). Built once per view, so a
 * shifted row costs six subarray views instead of recomputing its columns (zones, sines) every frame.
 */
const lineColumnCache = new Map<string, { columns: Columns; perLine: number; step: number }>()

function lineColumns(width: number, uSpan: number) {
  const key = `${width}:${uSpan}`
  let table = lineColumnCache.get(key)
  if (!table) {
    const step = uSpan / width
    const perLine = Math.round(1 / step)
    const columns = createColumns(perLine + width)
    fillColumns(columns, 0, step * (perLine + width))
    table = { columns, perLine, step }
    lineColumnCache.set(key, table)
  }
  return table
}

/** Columns of a row shifted by `lineShift` (line fraction), to the nearest column step (< 0.1 µs). */
function shiftedRow(width: number, uStart: number, uSpan: number, lineShift: number): Columns {
  const { columns, perLine, step } = lineColumns(width, uSpan)
  const from = ((Math.round((uStart + lineShift) / step) % perLine) + perLine) % perLine
  const to = from + width
  return {
    u: columns.u.subarray(from, to), zone: columns.zone.subarray(from, to), sinceSync: columns.sinceSync.subarray(from, to),
    burst: columns.burst.subarray(from, to), chroma: columns.chroma.subarray(from, to), pixel: columns.pixel.subarray(from, to),
  }
}

/** Index of the timeline write in force at frame cycle `target` (`timelineCodeAt`); -1 = before the first. */
function writeIndex(at: Float64Array, target: number): number {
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
  return found
}

/**
 * Composite receiver for chains with a board that generates its whole signal (e.g. the Phasor): PAL decoded from
 * the voltage (sync separation, burst-locked U / V, delay line) instead of from the source raster.
 */
const receiver = createPalReceiver({
  lines: LINES,
  lineCycles: LINE_CYCLES,
  frameCycles: FRAME_CYCLES,
  cyclesPerUs: CPU_CYCLES_PER_US,
  hSyncUs: H_SYNC_US,
  activeStart: ACTIVE.start,
  activeEnd: ACTIVE.end,
  pictureFirstLine: FIELDS[0][0],
  pictureLastLine: FIELDS[0][1],
  syncTip: VOLTAGE.syncTip,
  black: VOLTAGE.black,
  peakWhite: VOLTAGE.peakWhite,
  burstAmplitude: VOLTAGE.burstAmplitude,
  syncSlice: SYNC_SLICE_VOLTAGE,
  subcarrierPerLine: SUBCARRIER_PER_LINE,
})

function drawFrame(
  ctx: FrameContext,
  timelines: SignalChain,
  pixels: Uint8ClampedArray | null,
  displayMode: DisplayMode,
  colorMode: ColorMode,
  key: string,
): ReceiverLock | null {
  const generator = lastGeneratorStage(timelines)
  if (generator >= 0) {
    // Without vertical lock the TV view shows the frame's lines rolling, as for the mux chains.
    let roll: number | null = null
    const lock = receiver.drawFrame(ctx, timelines, generator, displayMode, colorMode, key, {
      raw: RAW_ROWS,
      unlockedTv: (row) => RAW_ROWS[(TV_RAW_INDEX[row] + (roll ??= verticalRoll(key, false))) % LINES],
    })
    if (lock?.vertical) verticalRoll(key, true)
    return lock
  }
  return drawMuxFrame(ctx, timelines, pixels, displayMode, colorMode, key)
}

/** Mux chains on the source: the source raster through each board's 4051 stages. */
function drawMuxFrame(
  ctx: FrameContext,
  timelines: SignalChain,
  pixels: Uint8ClampedArray | null,
  displayMode: DisplayMode,
  colorMode: ColorMode,
  key: string,
): ReceiverLock | null {
  const { width, height } = ctx.canvas
  const image = ctx.createImageData(width, height)
  // Int32 view: the packed RGBA words are int32 values (`OPAQUE | …`), stored without a uint32 conversion.
  const out = new Int32Array(image.data.buffer, image.data.byteOffset, width * height)
  const tv = displayMode === 'tv'
  const color = colorMode === 'color'
  const rows = tv ? TV_ROWS : RAW_ROWS
  const uStart = tv ? ACTIVE.start : 0
  const uSpan = tv ? ACTIVE_SPAN : 1
  const stages = timelines.length
  // TV view behaves like a receiver: non-standard V sync rolls the picture, non-standard H sync shifts lines.
  const lock = tv ? chainSync(key, timelines) : null
  const roll = lock ? verticalRoll(key, lock.vertical) : 0
  const shift = lock ? horizontalDrift(lock) : null

  const fixedColumns = viewColumns(width, uStart, uSpan)
  const writes = timelines.map((timeline) => timeline.at)
  const writeCodes = timelines.map((timeline) => timeline.codes)
  const writeLevels = timelines.map((timeline) => timeline.levels)
  /** Per stage: write index in force and mux code; per pixel: the codes (and DC levels) along the chain. */
  const cursor = new Int32Array(stages)
  const codes = new Uint8Array(stages)
  const stageLevels = new Float32Array(stages)
  const screenRow = (row: number) => Math.floor((row / rows.length) * height)

  for (let row = 0; row < rows.length; row++) {
    const y0 = screenRow(row)
    const y1 = Math.min(height, Math.max(y0 + 1, screenRow(row + 1)))
    // More lines than screen rows (raw view): a line drawn over completely by the next one is skipped.
    if (row + 1 < rows.length && screenRow(row + 1) === y0 && Math.min(height, Math.max(y0 + 1, screenRow(row + 2))) >= y1) continue
    const line = tv ? RAW_ROWS[(TV_RAW_INDEX[row] + roll) % LINES] : rows[row]
    const lineShift = shift ? shift[line] : 0
    const columns = lineShift === 0 ? fixedColumns : shiftedRow(width, uStart, uSpan, lineShift)
    const { u: us, zone: zones, sinceSync, burst, chroma, pixel } = columns

    // Per-line values of the signal model.
    const type = lineClass(line)
    const visible = type === 'visible'
    const burstOn = BURST_BLANKED[line] !== 1
    const rasterBase = visible && pixels ? (rasterRow(line) as number) * RASTER_WIDTH : -1
    const alternationSign = line & 1 ? 1 : -1
    const lineCycle = line - 1
    /** Line with equalizing or broad pulses in either half: elsewhere sync is just the sync-tip zone. */
    const verticalSyncLine = (EQUALIZING_HALF_LINES[2 * line] | EQUALIZING_HALF_LINES[2 * line + 1]
      | FIELD_SYNC_HALF_LINES[2 * line] | FIELD_SYNC_HALF_LINES[2 * line + 1]) !== 0
    const rowStart = y0 * width
    let previousTarget = Infinity
    /** The codes hold until the earliest next write of any stage: the stage loop runs only where a code changes. */
    let nextChange = -Infinity
    let noBlackOrSync = true
    let inversions = 0
    let burstInversions = 0
    /** A DC stage (sync, black, board level) fixes the output to `dcRgba` until the codes change. */
    let dcFixed = false
    let dcRgba = 0

    for (let x = 0; x < width; x++) {
      const u = us[x]
      // Mux codes at this point: cursors advance along the line (restart after a wrap of a shifted line).
      const target = (lineCycle + u) * LINE_CYCLES
      if (target < previousTarget || target >= nextChange) {
        noBlackOrSync = true
        inversions = 0
        burstInversions = 0
        nextChange = Infinity
        for (let stage = 0; stage < stages; stage++) {
          const at = writes[stage]
          const stageCodes = writeCodes[stage]
          let index = cursor[stage]
          if (target < previousTarget) index = writeIndex(at, target)
          else while (index + 1 < at.length && at[index + 1] <= target) index++
          cursor[stage] = index
          if (index + 1 < at.length && at[index + 1] < nextChange) nextChange = at[index + 1]
          const current = index >= 0 ? index : stageCodes.length - 1
          const code = stageCodes.length === 0 ? MUX.video : stageCodes[current]
          codes[stage] = code
          if (code === MUX.levelDac) {
            stageLevels[stage] = writeLevels[stage][current]
            noBlackOrSync = false
          } else if (code === MUX.black || code === MUX.sync) noBlackOrSync = false
          else if (code === MUX.invertedVideo) inversions++
          else if (code === MUX.invertedBurst) {
            inversions++
            burstInversions++
          }
        }
        // 4051 stages (`muxOutput`) with a fixed sync / black / board DC input: the output does not depend on the
        // composite, only inverting stages after the last fixed input mirror it (black ↔ peak white).
        dcFixed = !noBlackOrSync
        if (dcFixed) {
          let voltage = 0
          for (let stage = 0; stage < stages; stage++) {
            const code = codes[stage]
            if (code === MUX.sync) voltage = VOLTAGE.syncTip
            else if (code === MUX.black) voltage = VOLTAGE.black
            else if (code === MUX.levelDac) voltage = stageLevels[stage]
            else if (code === MUX.invertedVideo || code === MUX.invertedBurst) voltage = VOLTAGE.black + VOLTAGE.peakWhite - voltage
          }
          const level = Math.round(displayLevel(voltage, tv) * 255)
          dcRgba = OPAQUE | (level << 16) | (level << 8) | level
        }
      }
      previousTarget = target
      if (dcFixed) {
        out[rowStart + x] = dcRgba
        continue
      }

      // Clean composite at this point (`inSync` / `cleanSignalAt`).
      const zone = zones[x]
      let sync = zone === SYNC_TIP_ZONE
      if (verticalSyncLine) {
        const since = sinceSync[x]
        const half = 2 * line + (since >= HALF_LINE_US ? 1 : 0)
        const equalizing = EQUALIZING_HALF_LINES[half] === 1
        if (equalizing || FIELD_SYNC_HALF_LINES[half] === 1) sync = since >= 0 && since % HALF_LINE_US < (equalizing ? EQUALIZING_PULSE_US : BROAD_PULSE_US)
      }

      let rgba: number
      if (color && visible && noBlackOrSync && !sync && zone === ACTIVE_ZONE) {
        // Picture: source colour, inverted by an odd number of inverting stages, hue error from `bi`.
        let sr = GREY
        let sg = GREY
        let sb = GREY
        if (rasterBase >= 0) {
          const offset = (rasterBase + pixel[x]) * 4
          const source = pixels as Uint8ClampedArray
          sr = source[offset]
          sg = source[offset + 1]
          sb = source[offset + 2]
        }
        const inverted = inversions % 2 === 1
        const alternation = alternationSign * chroma[x]
        const gain = (burstInversions % 2 === 1 ? -1 : 1) * CHROMA_ERROR_GAIN * alternation
        const red = sr + (sb - sr) * gain
        const green = sg + (sg - GREY) * gain
        const blue = sb + (red - sb) * gain
        rgba = OPAQUE | (shownChannel(blue, inverted, tv) << 16) | (shownChannel(green, inverted, tv) << 8) | shownChannel(red, inverted, tv)
      } else {
        let voltage: number
        if (sync) voltage = VOLTAGE.syncTip
        else if (type === 'field-sync') voltage = VOLTAGE.blanking
        else if (zone === BURST_ZONE && burstOn) voltage = VOLTAGE.blanking + VOLTAGE.burstAmplitude * burst[x]
        else if (zone !== ACTIVE_ZONE) voltage = VOLTAGE.blanking
        else if (!visible) voltage = VOLTAGE.black
        else {
          let luminance = DEFAULT_LUMINANCE
          if (rasterBase >= 0) {
            const offset = (rasterBase + pixel[x]) * 4
            const source = pixels as Uint8ClampedArray
            luminance = (source[offset] * LUMA_R + source[offset + 1] * LUMA_G + source[offset + 2] * LUMA_B) / 255
          }
          voltage = VOLTAGE.black + clamp(luminance, 0, 1) * (VOLTAGE.peakWhite - VOLTAGE.black)
        }
        // 4051 stages (`muxOutput`) without a fixed input (those spans are `dcFixed`): each inverting stage mirrors
        // black ↔ peak white.
        for (let mirror = 0; mirror < inversions; mirror++) voltage = VOLTAGE.black + VOLTAGE.peakWhite - voltage
        const level = Math.round(displayLevel(voltage, tv) * 255)
        rgba = OPAQUE | (level << 16) | (level << 8) | level
      }
      out[rowStart + x] = rgba
    }
    // Remaining screen rows of this line are copies of the first.
    for (let y = y0 + 1; y < y1; y++) out.copyWithin(y * width, y0 * width, (y0 + 1) * width)
  }

  ctx.putImageData(image, 0, 0)
  return lock ? { vertical: lock.vertical } : null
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
  cyclesPerSecond: CYCLES_PER_SECOND,
  lineCycles: LINE_CYCLES,
  frameCycles: FRAME_CYCLES,
  rasterWidth: RASTER_WIDTH,
  rasterHeight: RASTER_HEIGHT,
  pixelAspect: PIXEL_ASPECT,
  syncSliceVoltage: SYNC_SLICE_VOLTAGE,
  signals: SIGNALS,
  lineZones: LINE_ZONES,
  lineZone,
  lineZoneName,
  signalAt,
  rasterPosition,
  screenPosition,
  inputVoltageAtCycle,
  comparator,
  digitalInput,
  drawFrame,
}

