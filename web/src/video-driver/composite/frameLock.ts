import type { CompositeTiming } from './compositeTiming'
import type { FieldSync, SyncPulse, SyncSeparator } from './syncSeparator'

/**
 * How a TV locks to one frame of signal, shared by the receivers of chains whose signal a board makes or the standard
 * encoder made (the sampled composite receiver and the digital model receiver): which field syncs start fields, when
 * the vertical hold holds, which fields the TV view shows, and which line each screen row shows (lines from their
 * line syncs, an H flywheel where one is missing). The receivers differ only in how they find the syncs and fill the
 * rows.
 *
 * Positions are in the receiver's samples (`period` source cycles each), in time order: sample 0 is at frame time
 * `first` (negative: one frame earlier). A board's snapshot is a circular buffer whose seam is at position 0 (the
 * oldest data first, the newest last); the standard encoder's frame repeats (no seam: a field goes on past the end).
 */

/** Raw view: the line drawn on each screen row; TV view without vertical lock: the line each row shows. */
export type RowLines = { raw: readonly number[]; unlockedTv: (row: number) => number }

/** A field sync group starting this soon after the frame's seam may be the tail of one cut by it. */
const SEAM_GROUP_LINES = 4

/** A frame's samples and where it is cut: `seam` 0 (a snapshot) or -1 (none: a repeating frame or no seam known). */
export type FrameSpan = { count: number; period: number; seam: number; repeating: boolean }

/** The fields a TV locks to in a frame. */
export type FieldLock = {
  fields: FieldSync[]
  /** Field sync spacings (lines) the vertical hold compared. */
  spacings: number[]
  vertical: boolean
  /** Fields the TV view shows on even / odd rows (undefined without vertical hold). */
  even: FieldSync | undefined
  odd: FieldSync | undefined
  /** A field whose picture runs past the frame's end (the seam): it mixes two moments. */
  cut: (field: FieldSync) => boolean
}

/** What rows are drawn from: the frame's line syncs and shown fields. */
export type RowFrame = FrameSpan & {
  /** Frame time of sample 0. */
  first: number
  /** H-sync lines: 0H (position), in time order. */
  lineStarts: Float64Array
  lineCount: number
  even: FieldSync | undefined
  odd: FieldSync | undefined
}

export type FrameLock = ReturnType<typeof createFrameLock>

export function createFrameLock(timing: CompositeTiming, separator: SyncSeparator) {
  const { standard, lineCycles, frameCycles, ticksPerUs: cyclesPerUs, hSyncUs, samplesPerLine } = timing
  const [pictureFirstLine, pictureLastLine] = standard.fields[0]
  /** Line the field sync's broad pulses start on (a found field sync's `start`): PAL 1, NTSC 4. */
  const fieldSyncLine = standard.fieldSyncSequence[0][0]
  const pictureLines = pictureLastLine - pictureFirstLine + 1

  /** Samples from the seam to `position` (Infinity: no seam). */
  const afterSeam = ({ seam, count }: FrameSpan, position: number) =>
    seam >= 0 ? (((position - seam) % count) + count) % count : Infinity

  /** Field syncs among `pulses` (positions in samples of the nominal 4 fsc grid's line length `samplesPerLine`): a
   *  group at the very start of a snapshot may be the tail of one that started before, so it does not start a field. */
  function fieldsOf(frame: FrameSpan, pulses: readonly SyncPulse[]): FieldSync[] {
    return separator.fieldSyncs(pulses, samplesPerLine, (start) => afterSeam(frame, start) >= SEAM_GROUP_LINES * samplesPerLine)
  }

  /**
   * Vertical hold and the fields shown. Field syncs at field spacing hold the picture (two fields on either side of
   * the seam are not compared). The frame is a circular buffer, so a field whose picture runs past its end (the seam)
   * mixes two moments (and breaks the delay line there): fields clear of it come first. A repeating frame: no field is
   * cut, a picture running past the end goes on at the start. Interlaced: the first and the second field;
   * progressive (fields of one kind): the same field on both rows (line doubling).
   */
  function holdFields(frame: FrameSpan, fields: FieldSync[]): FieldLock {
    const { count, period, seam, repeating } = frame
    const spacings = fields.flatMap((field, index) => {
      if (index === 0) return []
      const previous = fields[index - 1].start
      return afterSeam(frame, field.start) < field.start - previous ? [] : [(field.start - previous) / samplesPerLine]
    })
    const vertical = fields.length > 0 && spacings.every(separator.fieldSpacingHolds)
    const pictureSpan = (pictureLastLine - fieldSyncLine + 1) * (lineCycles / period)
    const cut = (field: FieldSync) => !repeating && (seam < 0 ? field.start + pictureSpan >= count : field.start + pictureSpan > count)
    const clear = (list: FieldSync[]) => [...list].sort((a, b) => Number(cut(a)) - Number(cut(b)))
    const firstFields = clear(fields.filter((field) => !field.second))
    const secondFields = clear(fields.filter((field) => field.second))
    const fieldOf = (second: boolean) => {
      if (!vertical) return undefined
      if (second && secondFields.length) return secondFields[0]
      if (!second && firstFields.length) return firstFields[0]
      return (firstFields.length ? firstFields : secondFields)[0]
    }
    return { fields, spacings, vertical, even: fieldOf(false), odd: fieldOf(true), cut }
  }

  /** Index of the H-sync line nearest position `at` within `range` samples, or -1. */
  function nearestLine(lineStarts: Float64Array, lineCount: number, at: number, range: number): number {
    let low = 0
    let high = lineCount
    while (low < high) {
      const middle = (low + high) >> 1
      if (lineStarts[middle] < at) low = middle + 1
      else high = middle
    }
    let best = -1
    let distance = range
    for (const index of [low - 1, low]) {
      if (index < 0 || index >= lineCount) continue
      const gap = Math.abs(lineStarts[index] - at)
      if (gap <= distance) {
        best = index
        distance = gap
      }
    }
    return best
  }

  /** Rows of the TV view (two per picture line: the even and the odd field) or of the raw view. */
  const rowCount = (tv: boolean, rows: RowLines) => (tv ? 2 * pictureLines : rows.raw.length)

  /**
   * Each screen row of a frame drawn `height` pixels high, top down (several rows on one pixel row: the last one
   * drawn): pixel rows `y0` (inclusive) to `y1`, the position of its line start (TV view: 0H, from the field's line
   * syncs, the H flywheel where one is missing, or without vertical hold the free-running line; raw view: the line
   * start on the frame's own lines) and the H-sync line it locked to (-1: none).
   */
  function forEachRow(frame: RowFrame, rows: RowLines, tv: boolean, height: number,
    visit: (y0: number, y1: number, base: number, line: number) => void) {
    const { count, period, first, repeating, lineStarts, lineCount, even, odd } = frame
    const count_ = rowCount(tv, rows)
    const screenRow = (row: number) => Math.floor((row / count_) * height)
    /** Position of frame time `time` (cycles), whatever the frame's seam. */
    const positionOf = (time: number) => ((((time - first) % frameCycles) + frameCycles) % frameCycles) / period
    const capture = separator.captureUs * (cyclesPerUs / period)
    // Without vertical hold the line oscillator still locks: any line sync within half a line.
    const freeCapture = (lineCycles / period) / 2
    for (let row = 0; row < count_; row++) {
      const y0 = screenRow(row)
      const y1 = Math.min(height, Math.max(y0 + 1, screenRow(row + 1)))
      if (row + 1 < count_ && screenRow(row + 1) === y0 && Math.min(height, Math.max(y0 + 1, screenRow(row + 2))) >= y1) continue
      if (!tv) {
        visit(y0, y1, positionOf((rows.raw[row] - 1) * lineCycles), -1)
        continue
      }
      let predicted: number
      const field = row & 1 ? odd : even
      if (field) {
        const line = pictureFirstLine + (row >> 1)
        predicted = field.start + (line - fieldSyncLine + (field.second ? 0.5 : 0)) * (lineCycles / period)
        // A repeating frame: the field's later lines go on at its start.
        if (repeating && predicted >= count) predicted -= count
      } else {
        predicted = positionOf((rows.unlockedTv(row) - 1) * lineCycles + hSyncUs * cyclesPerUs)
      }
      const nearest = nearestLine(lineStarts, lineCount, predicted, field ? capture : freeCapture)
      visit(y0, y1, nearest >= 0 ? lineStarts[nearest] : predicted, nearest)
    }
  }

  return { fieldsOf, holdFields, nearestLine, forEachRow, afterSeam, pictureFirstLine, pictureLastLine, fieldSyncLine }
}
