import type { DisplayMode } from '../videoDriver'
import { clamp } from '../../../core/math'
import type { CompositeTiming } from './compositeTiming'

/**
 * Where lines go: the source raster row of each picture line (fields interlaced, field 1 on even rows), and the
 * screen rows of the two TV screen views (raw: every line; TV: the picture lines), interlaced too.
 */
export type CompositeRaster = ReturnType<typeof createCompositeRaster>

export function createCompositeRaster(timing: CompositeTiming) {
  const { standard, lines, active } = timing
  const { width, height } = standard.raster
  const { fields } = standard
  const activeSpan = active.end - active.start

  function computeRasterRow(line: number): number | null {
    for (let field = 0; field < fields.length; field++) {
      const [first, last] = fields[field]
      if (line >= first && line <= last) return Math.min(height - 1, (line - first) * fields.length + field)
    }
    return null
  }
  /** Raster row per line (-1: not a picture line). */
  const rasterRows = Int16Array.from({ length: lines + 1 }, (_, line) => computeRasterRow(line) ?? -1)

  /** Raster row of a picture line, or null. */
  function rasterRow(line: number): number | null {
    const row = rasterRows[line]
    return row === undefined ? computeRasterRow(line) : row < 0 ? null : row
  }

  /** Normalized source-raster point shown at (line, u), or null outside the picture. */
  function rasterPosition(line: number, u: number): { x: number; y: number } | null {
    const row = rasterRow(line)
    if (row === null || timing.lineZone(u) !== 'active-video') return null
    return { x: (u - active.start) / activeSpan, y: (row + 0.5) / height }
  }

  /** Byte offset of the raster pixel shown at (line, u), or null outside the picture. */
  function pixelOffset(line: number, u: number): number | null {
    const row = rasterRow(line)
    if (row === null) return null
    const column = Math.round(clamp((u - active.start) / activeSpan, 0, 1) * (width - 1))
    return (row * width + column) * 4
  }

  /** Line offset between the fields: field 2 line = field 1 line + offset (PAL: 313, e.g. 23 ↔ 336). */
  const fieldOffset = fields[1][0] - fields[0][0]
  /** Interlaced position of a line: field 1 on even positions, field 2 (from the line whose second half starts it)
   *  on odd positions, each below its field 1 partner. */
  const interlacedPosition = (line: number) => (line <= lines - fieldOffset ? 2 * line : 2 * (line - fieldOffset) + 1)
  /** Screen row → line, both views interlaced: raw view every line (PAL: 313, 1, 314, 2, …), TV view the picture. */
  const rawRows = Array.from({ length: lines }, (_, index) => index + 1).sort((a, b) => interlacedPosition(a) - interlacedPosition(b))
  const tvRows = rawRows.reduce<number[]>((rows, line) => {
    const row = rasterRow(line)
    if (row !== null) rows[row] = line
    return rows
  }, [])
  /** Raw-row index of each TV row: a rolling picture moves through all the rows (VBI as the black bar). */
  const tvRawIndex = tvRows.map((line) => rawRows.indexOf(line))
  /** Screen row of each line in raw / TV view (-1: not shown). */
  const rawRowOfLine = Int16Array.from({ length: lines + 1 }, (_, line) => rawRows.indexOf(line))
  const tvRowOfLine = Int16Array.from({ length: lines + 1 }, (_, line) => tvRows.indexOf(line))

  /** Point of (line, u) on a screen canvas, as the renderers lay the view out (rows evenly over the height). */
  function screenPosition(line: number, u: number, displayMode: DisplayMode): { x: number; y: number } | null {
    const tv = displayMode === 'tv'
    const row = (tv ? tvRowOfLine : rawRowOfLine)[line] ?? -1
    if (row < 0) return null
    const x = tv ? (u - active.start) / activeSpan : u
    if (x < 0 || x > 1) return null
    return { x, y: (row + 0.5) / (tv ? tvRows : rawRows).length }
  }

  return { width, height, activeSpan, rasterRow, rasterPosition, pixelOffset, rawRows, tvRows, tvRawIndex, screenPosition }
}
