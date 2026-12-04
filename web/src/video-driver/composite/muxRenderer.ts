import { OUTPUT, mirroredVoltage, stageVoltage } from '../../board-driver/boardOutput'
import { switchIndexAt, type OutputChain } from '../../board-driver/outputTimeline'
import { clamp } from '../../math'
import type { ColorMode, DisplayMode, FrameContext, ReceiverLock } from '../videoDriver'
import { DEFAULT_LUMINANCE, MODEL_SUBCARRIER_RAD_PER_LINE, type CompositeSignal } from './compositeSignal'
import type { CompositeRaster } from './compositeRaster'
import type { CompositeTiming } from './compositeTiming'
import type { createMuxSync } from './muxSync'

/**
 * TV screen of a board chain on the source (4051 boards): the picture is rebuilt from the source raster and each
 * board's output switches, not decoded from a composite voltage. Colour is the source's, inverted by the inverting
 * path, with a model hue error where the burst is inverted. Per-pixel work only uses per-column tables (u and
 * everything derived from it), per-row values and one code per stage read through a cursor that only moves forward
 * along the line.
 */

/** Strength of the model hue error from the colour phase alternation / an inverted burst. */
const CHROMA_ERROR_GAIN = 0.18
/** Opaque black, RGBA bytes as one little-endian 32-bit word. */
const OPAQUE = 0xff000000

/** Column tables of a frame row: `u` and the values the signal model derives from it. */
type Columns = {
  u: Float64Array
  /** Index into the line zones. */
  zone: Uint8Array
  /** µs from 0H (`inSync`). */
  sinceSync: Float64Array
  /** Model subcarrier in the burst and in the picture (hue error). */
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

export function createMuxRenderer(
  timing: CompositeTiming,
  raster: CompositeRaster,
  signal: CompositeSignal,
  sync: ReturnType<typeof createMuxSync>,
  verticalRoll: (key: string, locked: boolean) => number,
) {
  const { standard, lines: LINES, lineUs, halfLineUs, lineCycles, lineZones, active, hSyncUs, lineClass } = timing
  const { burstBlanked, equalizingHalfLines, fieldSyncHalfLines } = timing
  const { levels, equalizingPulseUs, broadPulseUs } = standard
  const { luma, alternatingV } = standard.colour
  const { rasterRow, rawRows, tvRows, tvRawIndex, activeSpan } = raster
  const rasterWidth = raster.width

  const zoneIndexOf = new Map(lineZones.map((span, index) => [span.zone, index]))
  const SYNC_TIP_ZONE = zoneIndexOf.get('sync-tip') as number
  const BURST_ZONE = zoneIndexOf.get('color-burst') as number
  const ACTIVE_ZONE = zoneIndexOf.get('active-video') as number
  const GREY = DEFAULT_LUMINANCE * 255

  /** Display brightness 0..1: raw view plots voltage, TV view maps black..peak white. */
  const displayLevel = (voltage: number, tv: boolean) =>
    tv ? clamp((voltage - levels.black) / (levels.peakWhite - levels.black), 0, 1) : signal.normalizeVoltage(voltage)
  /** Raw view: display level of the picture range (black..peak white) on the sync tip..peak white scale. */
  const RAW_BLACK_LEVEL = (levels.black - levels.syncTip) / (levels.peakWhite - levels.syncTip)
  const RAW_PICTURE_SPAN = (levels.peakWhite - levels.black) / (levels.peakWhite - levels.syncTip)
  const RAW_BLACK_255 = RAW_BLACK_LEVEL * 255

  /** Shown value (0..255) of a source colour channel after the chain, inverted by an odd number of inverting stages
   *  (`displayLevel` of the picture voltage, folded into constants: it runs three times per picture pixel). */
  function shownChannel(channel: number, inverted: boolean, tv: boolean): number {
    let y = channel < 0 ? 0 : channel > 255 ? 255 : channel
    if (inverted) y = 255 - y
    // (v + 0.5) | 0 = Math.round(v) for v >= 0.
    return (tv ? y + 0.5 : RAW_BLACK_255 + y * RAW_PICTURE_SPAN + 0.5) | 0
  }

  function zoneIndex(u: number): number {
    for (let index = 0; index < lineZones.length; index++) if (u >= lineZones[index].start && u < lineZones[index].end) return index
    return lineZones.length - 1
  }

  /** Fill `columns`: column x at u = uStart + x / width · uSpan, wrapped into the line. */
  function fillColumns(columns: Columns, uStart: number, uSpan: number) {
    const width = columns.u.length
    for (let x = 0; x < width; x++) {
      let u = uStart + (x / width) * uSpan
      if (u >= 1 || u < 0) u = ((u % 1) + 1) % 1
      columns.u[x] = u
      columns.zone[x] = zoneIndex(u)
      columns.sinceSync[x] = u * lineUs - hSyncUs
      columns.burst[x] = Math.sin(u * MODEL_SUBCARRIER_RAD_PER_LINE)
      columns.chroma[x] = Math.sin((u - active.start) * MODEL_SUBCARRIER_RAD_PER_LINE)
      columns.pixel[x] = Math.round(clamp((u - active.start) / activeSpan, 0, 1) * (rasterWidth - 1))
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

  return function drawMuxFrame(
    ctx: FrameContext,
    chain: OutputChain,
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
    const rows = tv ? tvRows : rawRows
    const uStart = tv ? active.start : 0
    const uSpan = tv ? activeSpan : 1
    const stages = chain.length
    // TV view behaves like a receiver: non-standard V sync rolls the picture, non-standard H sync shifts lines.
    const lock = tv ? sync.chainSync(key, chain) : null
    const roll = lock ? verticalRoll(key, lock.vertical) : 0
    const shift = lock ? sync.horizontalDrift(lock) : null

    const fixedColumns = viewColumns(width, uStart, uSpan)
    const writes = chain.map((timeline) => timeline.at)
    const writeCodes = chain.map((timeline) => timeline.codes)
    const writeLevels = chain.map((timeline) => timeline.levels)
    /** Per stage: switch index in force and output code; per pixel: the codes (and DC levels) along the chain. */
    const cursor = new Int32Array(stages)
    const codes = new Uint8Array(stages)
    const stageLevels = new Float32Array(stages)
    const screenRow = (row: number) => Math.floor((row / rows.length) * height)

    for (let row = 0; row < rows.length; row++) {
      const y0 = screenRow(row)
      const y1 = Math.min(height, Math.max(y0 + 1, screenRow(row + 1)))
      // More lines than screen rows (raw view): a line drawn over completely by the next one is skipped.
      if (row + 1 < rows.length && screenRow(row + 1) === y0 && Math.min(height, Math.max(y0 + 1, screenRow(row + 2))) >= y1) continue
      const line = tv ? rawRows[(tvRawIndex[row] + roll) % LINES] : rows[row]
      const lineShift = shift ? shift[line] : 0
      const columns = lineShift === 0 ? fixedColumns : shiftedRow(width, uStart, uSpan, lineShift)
      const { u: us, zone: zones, sinceSync, burst, chroma, pixel } = columns

      // Per-line values of the signal model.
      const type = lineClass(line)
      const visible = type === 'visible'
      const burstOn = burstBlanked[line] !== 1
      const rasterBase = visible && pixels ? (rasterRow(line) as number) * rasterWidth : -1
      const alternationSign = alternatingV && !(line & 1) ? -1 : 1
      const lineCycle = line - 1
      /** Line with equalizing or broad pulses in either half: elsewhere sync is just the sync-tip zone. */
      const verticalSyncLine = (equalizingHalfLines[2 * line] | equalizingHalfLines[2 * line + 1]
        | fieldSyncHalfLines[2 * line] | fieldSyncHalfLines[2 * line + 1]) !== 0
      const rowStart = y0 * width
      let previousTarget = Infinity
      /** The codes hold until the earliest next switch of any stage: the stage loop runs only where a code changes. */
      let nextChange = -Infinity
      let noBlackOrSync = true
      let inversions = 0
      let burstInversions = 0
      /** A fixed stage (sync, black, board level) sets the output to `dcRgba` until the codes change. */
      let dcFixed = false
      let dcRgba = 0

      for (let x = 0; x < width; x++) {
        const u = us[x]
        // Codes at this point: cursors advance along the line (restart after a wrap of a shifted line).
        const target = (lineCycle + u) * lineCycles
        if (target < previousTarget || target >= nextChange) {
          noBlackOrSync = true
          inversions = 0
          burstInversions = 0
          nextChange = Infinity
          for (let stage = 0; stage < stages; stage++) {
            const at = writes[stage]
            const stageCodes = writeCodes[stage]
            let index = cursor[stage]
            if (target < previousTarget) index = switchIndexAt(at, target)
            else while (index + 1 < at.length && at[index + 1] <= target) index++
            cursor[stage] = index
            if (index + 1 < at.length && at[index + 1] < nextChange) nextChange = at[index + 1]
            const current = index >= 0 ? index : stageCodes.length - 1
            const code = stageCodes.length === 0 ? OUTPUT.video : stageCodes[current]
            codes[stage] = code
            if (code === OUTPUT.levelDac) {
              stageLevels[stage] = writeLevels[stage][current]
              noBlackOrSync = false
            } else if (code === OUTPUT.black || code === OUTPUT.sync) noBlackOrSync = false
            else if (code === OUTPUT.invertedVideo) inversions++
            else if (code === OUTPUT.invertedBurst) {
              inversions++
              burstInversions++
            }
          }
          // A fixed stage: the output does not depend on the composite, only inverting stages after it mirror it.
          dcFixed = !noBlackOrSync
          if (dcFixed) {
            let voltage = 0
            for (let stage = 0; stage < stages; stage++) voltage = stageVoltage(codes[stage], stageLevels[stage], voltage, levels)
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
        let inSync = zone === SYNC_TIP_ZONE
        if (verticalSyncLine) {
          const since = sinceSync[x]
          const half = 2 * line + (since >= halfLineUs ? 1 : 0)
          const equalizing = equalizingHalfLines[half] === 1
          if (equalizing || fieldSyncHalfLines[half] === 1) inSync = since >= 0 && since % halfLineUs < (equalizing ? equalizingPulseUs : broadPulseUs)
        }

        let rgba: number
        if (color && visible && noBlackOrSync && !inSync && zone === ACTIVE_ZONE) {
          // Picture: source colour, inverted by an odd number of inverting stages, hue error from an inverted burst.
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
          if (inSync) voltage = levels.syncTip
          else if (type === 'field-sync') voltage = levels.blanking
          else if (zone === BURST_ZONE && burstOn) voltage = levels.blanking + levels.burstAmplitude * burst[x]
          else if (zone !== ACTIVE_ZONE) voltage = levels.blanking
          else if (!visible) voltage = levels.black
          else {
            let luminance = DEFAULT_LUMINANCE
            if (rasterBase >= 0) {
              const offset = (rasterBase + pixel[x]) * 4
              const source = pixels as Uint8ClampedArray
              luminance = (source[offset] * luma.r + source[offset + 1] * luma.g + source[offset + 2] * luma.b) / 255
            }
            voltage = levels.black + clamp(luminance, 0, 1) * (levels.peakWhite - levels.black)
          }
          // Stages without a fixed input (those spans are `dcFixed`): each inverting stage mirrors the voltage.
          for (let mirror = 0; mirror < inversions; mirror++) voltage = mirroredVoltage(voltage, levels)
          const level = Math.round(displayLevel(voltage, tv) * 255)
          rgba = OPAQUE | (level << 16) | (level << 8) | level
        }
        out[rowStart + x] = rgba
      }
      // Remaining screen rows of this line are copies of the first.
      for (let y = y0 + 1; y < y1; y++) out.copyWithin(y * width, y0 * width, (y0 + 1) * width)
    }

    ctx.putImageData(image, 0, 0)
    return lock ? { vertical: lock.vertical, notes: lock.notes } : null
  }
}
