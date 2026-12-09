import { round } from '../../../core/math'
import type { LineZone } from '../videoDriver'
import type { CompositeTiming } from './compositeTiming'
import type { Duration, Range } from './compositeStandard'

/**
 * The TV screens' sync separator, shared by both receivers (board chains on the source, and boards that generate
 * their signal): which sync pulses a real TV takes as line syncs, equalizing or broad pulses (the standard's
 * `receiver` tolerances), where its vertical integrator finds the field syncs and when the vertical oscillator holds.
 * Also the compliance check against the standard (the tolerances of its durations, the pulses its field sync
 * sequences make), reported on the TV screen, not used to lock.
 * Pulse widths are in µs; positions in the caller's unit (cycles, samples, µs), with the line length in that unit.
 */

/** Line zone durations (µs) a receiver measured on the signal's picture lines (zones it cannot tell are left out). */
export type MeasuredZones = Partial<Record<LineZone, number>>

export type PulseClass = 'h' | 'equalizing' | 'broad' | 'other'
/** A sync pulse: leading edge (caller's unit) and width (µs). */
export type SyncPulse = { at: number; width: number }
/** A field sync: the first broad pulse of a group, whether it lies half a line off the line syncs (second field of an
 *  interlaced frame), how many broad pulses the group has, and the equalizing pulses right before and after it
 *  (undefined where the pulse list cuts the run). */
export type FieldSync = { start: number; second: boolean; broads: number; preEqualizing?: number; postEqualizing?: number }

/** Broad pulses less than this many lines apart belong to one field sync. */
const FIELD_GROUP_LINES = 1.5
/** Interlaced field spacing, ± lines, for the compliance check. */
const INTERLACE_TOLERANCE_LINES = 0.1
/** Lines without a line sync on the grid after which a mid-line one starts a new grid. */
const MID_LINE_HOLD_LINES = 2

const within = ([min, max]: Range, value: number) => value >= min && value <= max
export const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]

export type SyncSeparator = ReturnType<typeof createSyncSeparator>

export function createSyncSeparator(timing: CompositeTiming) {
  const { standard, lineSync, fieldSyncPulses } = timing
  const { receiver } = standard
  const interlacedFieldLines = standard.lines / 2

  /** What a real TV takes a pulse of `widthUs` for. */
  function classify(widthUs: number): PulseClass {
    if (within(receiver.equalizingUs, widthUs)) return 'equalizing'
    if (within(receiver.lineSyncUs, widthUs)) return 'h'
    if (within(receiver.broadUs, widthUs)) return 'broad'
    return 'other'
  }

  /**
   * Field syncs among `pulses` (in time order, lines `lineLength` long): the first broad pulse of each group; `keep`
   * can drop a group start (e.g. one that may be the tail of a group cut off before the data). A field sync half a
   * line off the last line sync before it starts a second field.
   */
  function fieldSyncs(pulses: readonly SyncPulse[], lineLength: number, keep: (at: number) => boolean = () => true): FieldSync[] {
    const fields: FieldSync[] = []
    let lastLineSync = -Infinity
    let lastBroad = -Infinity
    let group: FieldSync | null = null
    /** Equalizing pulses in a row just before this pulse; undefined while the run started with the list. */
    let equalizingRun: number | undefined
    /** The group whose post-equalizing run is still being counted. */
    let after: FieldSync | null = null
    for (const pulse of pulses) {
      const kind = classify(pulse.width)
      // The line oscillator follows the line syncs on its grid: a line-sync-wide pulse half a line off it (e.g. a
      // board's 4 µs half-line pulses round the field sync) is not one, unless the grid was lost (no sync for lines).
      if (kind === 'h') {
        const phase = ((pulse.at - lastLineSync) / lineLength) % 1
        if (pulse.at - lastLineSync > MID_LINE_HOLD_LINES * lineLength || phase < 0.25 || phase > 0.75) lastLineSync = pulse.at
      }
      if (after) {
        if (kind === 'equalizing') after.postEqualizing = (after.postEqualizing ?? 0) + 1
        else if (kind !== 'broad') after = null
      }
      if (kind !== 'broad') {
        equalizingRun = kind === 'equalizing' ? (equalizingRun === undefined ? undefined : equalizingRun + 1) : 0
        continue
      }
      const continues = pulse.at - lastBroad < FIELD_GROUP_LINES * lineLength
      lastBroad = pulse.at
      if (continues) {
        if (group) {
          group.broads++
          group.postEqualizing = 0
        }
        continue
      }
      group = null
      after = null
      const preEqualizing = equalizingRun
      equalizingRun = 0
      if (!keep(pulse.at)) continue
      const offset = lastLineSync > -Infinity ? ((pulse.at - lastLineSync) / lineLength) % 1 : 0
      group = { start: pulse.at, second: offset > 0.25 && offset < 0.75, broads: 1, preEqualizing, postEqualizing: 0 }
      after = group
      fields.push(group)
    }
    // A run still open at the end of the list is cut.
    if (after) after.postEqualizing = undefined
    return fields
  }

  /** Field syncs this many lines apart keep the vertical oscillator locked. */
  const fieldSpacingHolds = (lines: number) => within(receiver.fieldLines, lines)

  /**
   * Where the signal departs from the standard: field structure (interlaced fields half a frame apart), pulse widths
   * outside their tolerance, pulses per field sync (equalizing before and after, broad) and the line zones the
   * receiver measured (`zones`) outside their tolerance. `spacings`: lines between consecutive field syncs;
   * `resolutionUs`: how finely the durations were measured (a receiver's sample period: a duration on the edge of its
   * tolerance measures up to that much off, and is not reported). Empty when the signal is standard.
   */
  function compliance(pulses: readonly SyncPulse[], fields: readonly FieldSync[], spacings: readonly number[], zones: MeasuredZones = {}, resolutionUs = 0): string[] {
    /** A measured duration within a tolerance, give or take the measurement's resolution. */
    const fits = ([min, max]: Range, us: number) => us >= min - resolutionUs && us <= max + resolutionUs
    const notes: string[] = []
    if (fields.length === 0) notes.push('no field sync')
    else if (spacings.length > 0) {
      const interlaced = spacings.every((lines) => Math.abs(lines - interlacedFieldLines) <= INTERLACE_TOLERANCE_LINES)
        && fields.every((field, index) => index === 0 || field.second !== fields[index - 1].second)
      if (!interlaced) {
        const distinct = [...new Set(spacings.map((value) => Math.round(value * 2) / 2))]
        const progressive = distinct.length === 1 && fields.every((field) => field.second === fields[0].second)
        notes.push(progressive
          ? `progressive fields of ${distinct[0]} lines (standard: interlaced, ${interlacedFieldLines})`
          : `fields ${distinct.join(' / ')} lines apart (standard: interlaced, ${interlacedFieldLines})`)
      }
    }
    const widths = (kind: PulseClass) => pulses.filter((pulse) => classify(pulse.width) === kind).map((pulse) => pulse.width)
    /** Pulses of `kind` whose width is outside the `duration`'s tolerance (none set: not checked). */
    const checkWidths = (kind: PulseClass, name: string, { tolerance }: Duration) => {
      if (!tolerance) return
      const off = widths(kind).filter((width) => !fits(tolerance, width))
      if (off.length) notes.push(`${name} ${median(off).toFixed(1)} µs (tolerance ${round(tolerance[0], 2)}–${round(tolerance[1], 2)} µs)`)
    }
    /** Pulses per field sync (counts cut by the pulse list are undefined, not checked). */
    const checkCounts = (name: string, counts: readonly (number | undefined)[], standardCount: number) => {
      const off = [...new Set(counts)].filter((count) => count !== undefined && count !== standardCount)
      if (off.length) notes.push(`${off.join(' / ')} ${name} per field (standard ${standardCount})`)
    }
    checkWidths('h', 'line syncs', lineSync)
    checkWidths('broad', 'broad pulses', standard.broadPulse)
    if (fields.length > 0 && widths('equalizing').length === 0) notes.push('no equalizing pulses')
    else {
      checkWidths('equalizing', 'equalizing pulses', standard.equalizingPulse)
      checkCounts('pre-equalizing pulses', fields.map((field) => field.preEqualizing), fieldSyncPulses.preEqualizing)
      checkCounts('post-equalizing pulses', fields.map((field) => field.postEqualizing), fieldSyncPulses.postEqualizing)
    }
    checkCounts('broad pulses', fields.map((field) => field.broads), fieldSyncPulses.broad)
    // Line zones with a tolerance (the line sync: every pulse, above).
    for (const { zone, tolerance } of standard.lineTiming) {
      const measured = zones[zone]
      if (!tolerance || zone === 'sync-tip' || measured === undefined || fits(tolerance, measured)) continue
      notes.push(`${zone.replaceAll('-', ' ')} ${measured.toFixed(2)} µs (tolerance ${round(tolerance[0], 2)}–${round(tolerance[1], 2)} µs)`)
    }
    return notes
  }

  return { classify, fieldSyncs, fieldSpacingHolds, compliance, captureUs: receiver.captureUs }
}
