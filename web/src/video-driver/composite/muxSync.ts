import { OUTPUT, fixedVoltage, isFixedOutput, isInvertingOutput } from '../../board-driver/boardOutput'
import { switchIndexAt, type OutputChain } from '../../board-driver/outputTimeline'
import { clamp } from '../../math'
import type { CompositeTiming } from './compositeTiming'
import { median, type MeasuredZones, type SyncPulse, type SyncSeparator } from './syncSeparator'

/**
 * Sync of a board chain on the source (mux chains), for its TV screen: the chain's sync tips over one frame, the
 * field syncs and vertical hold from the shared sync separator, the horizontal hold per line, and the line drift of
 * the horizontal oscillator.
 */

/** A line sync this close (µs) to where the line oscillator expects it is on time; farther, within the capture
 *  window, the horizontal AFC follows it (a displaced line). */
const ON_TIME_US = 1
/** Horizontal hold lost: random walk of the line position, per line, and its limit (µs). */
const H_DRIFT_STEP_US = 1.2
const H_DRIFT_MAX_US = 12
/** Fraction of the line offset kept on each line with a good sync (flywheel recapture). */
const H_RECAPTURE = 0.6
/** A recaptured offset below this (about a tenth of a TV pixel) is zero: the line uses the cached column tables
 *  again instead of recomputing them (the geometric recapture never reaches 0 by itself). */
const H_LOCKED_US = 0.005
/** Line timing measurement: every this many lines of the picture, from this long before 0H to this long after it. */
const MEASURE_EVERY_LINES = 24
const MEASURE_BEFORE_US = 6
const MEASURE_AFTER_US = 16
/** What the chain's output carries at a point of a picture line (`partAt`). */
const SYNC = 0
const BLANKING = 1
const BURST = 2
const PICTURE = 3
/** A DC level this close to blanking (volts) is blanking (outside the picture). */
const BLANKING_MARGIN_V = 0.05

/** Sync of one frame: vertical hold, per line the horizontal hold (`LINE_LOST` / `LINE_LOCKED` / `LINE_DISPLACED`)
 *  and, for displaced lines, the sync's offset from where it was expected (µs); and where it departs from the standard's tolerances. */
export type SyncLock = { vertical: boolean; lines: Uint8Array; offsets: Float32Array; notes: string[] }
const LINE_LOST = 0
const LINE_LOCKED = 1
/** A line sync, but not on time: the receiver's horizontal AFC follows it (e.g. blocks of early syncs). */
const LINE_DISPLACED = 2

export function createMuxSync(timing: CompositeTiming, separator: SyncSeparator) {
  const { lines: LINES, lineUs, ticksPerUs, lineCycles, frameCycles, hSyncUs, levels, equalizingHalfLines, fieldSyncHalfLines } = timing
  const hSyncCycles = hSyncUs * ticksPerUs
  const frameUs = frameCycles / ticksPerUs
  const usToCycles = (us: number) => Math.round(us * ticksPerUs)
  /** Pulses shorter than the shortest the receiver takes for a sync (an equalizing pulse) are glitches for the line
   *  phase search. */
  const minPhasePulse = usToCycles(timing.standard.receiver.equalizingUs[0])

  /** Clean composite sync tips, one byte per cycle (1 = sync); built on first use. */
  let cleanSyncMap: Uint8Array | null = null
  function cleanSync(): Uint8Array {
    if (cleanSyncMap) return cleanSyncMap
    cleanSyncMap = new Uint8Array(frameCycles)
    for (let cycle = 0; cycle < frameCycles; cycle++) {
      const line = Math.floor(cycle / lineCycles)
      cleanSyncMap[cycle] = timing.inSync(line + 1, (cycle - line * lineCycles) / lineCycles) ? 1 : 0
    }
    return cleanSyncMap
  }

  /**
   * Sync-tip map of a chain for one frame, one byte per cycle (1 = at sync level). Each stage's code holds over whole
   * cycle ranges, so they are applied as range fills on the clean map: levels are 0 above the slice, 1 sync tip, 2
   * mirrored sync tip (above peak white, back to sync if mirrored again).
   */
  function syncMap(chain: OutputChain): Uint8Array {
    const map = cleanSync().slice()
    for (const { at, codes, levels: switchLevels } of chain) {
      // Code i holds the cycles from ceil(at[i]) to before ceil(at[i + 1]); before the first switch the output still
      // holds the frame's last code.
      for (let index = -1; index < codes.length; index++) {
        const current = index < 0 ? codes.length - 1 : index
        const code = codes[current] ?? OUTPUT.video
        const from = index < 0 ? 0 : Math.ceil(at[index])
        const to = index + 1 < codes.length ? Math.ceil(at[index + 1]) : frameCycles
        if (to <= from) continue
        if (isFixedOutput(code)) map.fill(fixedVoltage(code, switchLevels[current], levels) < levels.syncSlice ? 1 : 0, from, to)
        else if (isInvertingOutput(code)) for (let cycle = from; cycle < to; cycle++) if (map[cycle]) map[cycle] = 3 - map[cycle]
      }
    }
    for (let cycle = 0; cycle < frameCycles; cycle++) if (map[cycle] === 2) map[cycle] = 0
    return map
  }

  const syncAt = (map: Uint8Array, cycle: number) => map[((cycle % frameCycles) + frameCycles) % frameCycles]

  /** First pulse of at least `minCycles` whose leading edge lies in [from, to]: edge and width in cycles. */
  function findPulse(map: Uint8Array, from: number, to: number, minCycles = 1): { edge: number; width: number } | null {
    for (let cycle = Math.round(from); cycle <= to; cycle++) {
      if (!syncAt(map, cycle) || syncAt(map, cycle - 1)) continue
      let width = 1
      while (width < lineCycles && syncAt(map, cycle + width)) width++
      if (width >= minCycles) return { edge: cycle, width }
    }
    return null
  }

  /**
   * Every sync pulse of the frame in time order (µs). The frame repeats, so the list starts after the longest gap
   * between broad pulses (a field sync is never cut in two) and runs once round the frame.
   */
  function framePulses(map: Uint8Array): SyncPulse[] {
    const pulses: SyncPulse[] = []
    for (let cycle = 0; cycle < frameCycles; cycle++) {
      if (!map[cycle] || syncAt(map, cycle - 1)) continue
      let width = 1
      while (width < frameCycles && syncAt(map, cycle + width)) width++
      pulses.push({ at: cycle / ticksPerUs, width: width / ticksPerUs })
    }
    const broads = pulses.flatMap((pulse, index) => separator.classify(pulse.width) === 'broad' ? [index] : [])
    if (broads.length === 0) return pulses
    let first = 0
    let longest = -1
    for (let k = 0; k < broads.length; k++) {
      const previous = broads[(k + broads.length - 1) % broads.length]
      const gap = (pulses[broads[k]].at - pulses[previous].at + frameUs) % frameUs || frameUs
      if (gap > longest) {
        longest = gap
        first = (previous + 1) % pulses.length
      }
    }
    // The group's post-equalizing pulses and the pulse that ends them stay at the end with it (counted whole).
    for (let skipped = 0; skipped < pulses.length && separator.classify(pulses[first].width) === 'equalizing'; skipped++) first = (first + 1) % pulses.length
    if (separator.classify(pulses[first].width) !== 'broad') first = (first + 1) % pulses.length
    return [...pulses.slice(first), ...pulses.slice(0, first).map((pulse) => ({ ...pulse, at: pulse.at + frameUs }))]
  }

  /** Pulse the standard has at the 0H (+ half a line) of `line`: a line sync, or none at mid-line. */
  const expectedPulse = (line: number, half: number) =>
    fieldSyncHalfLines[2 * line + half] || equalizingHalfLines[2 * line + half] ? 'vertical' : half === 0 ? 'h' : 'none'

  /** Line syncs this many lines apart, picture lines: where the line timing is measured. */
  const measureLines = Array.from({ length: LINES }, (_, index) => index + 1)
    .filter((line) => line % MEASURE_EVERY_LINES === 0 && timing.lineClass(line) === 'visible' && timing.lineClass(line - 1) === 'visible')
  const measureBefore = usToCycles(MEASURE_BEFORE_US)
  const measureParts = new Uint8Array(measureBefore + usToCycles(MEASURE_AFTER_US))

  /**
   * What the chain's output carries at a frame cycle (of a picture line): the source's zone through every stage. A
   * fixed stage sets sync below the slice, else a DC level (blanking outside the picture near blanking level, picture
   * otherwise); the inverting path mirrors blanking and sync above black (picture) and keeps a burst a burst.
   */
  function partAt(chain: OutputChain, cycle: number): number {
    const line = Math.floor(cycle / lineCycles)
    const u = (cycle - line * lineCycles) / lineCycles
    const zone = timing.lineZone(u)
    let part = zone === 'sync-tip' ? SYNC
      : zone === 'color-burst' && timing.burstBlanked[line + 1] !== 1 ? BURST
        : zone === 'active-video' ? PICTURE : BLANKING
    for (const { at, codes, levels: switchLevels } of chain) {
      if (codes.length === 0) continue
      const index = switchIndexAt(at, cycle)
      const current = index >= 0 ? index : codes.length - 1
      const code = codes[current]
      if (isFixedOutput(code)) {
        const volts = fixedVoltage(code, switchLevels[current], levels)
        part = volts < levels.syncSlice ? SYNC
          : part !== PICTURE && Math.abs(volts - levels.blanking) < BLANKING_MARGIN_V ? BLANKING : PICTURE
      } else if (isInvertingOutput(code) && part !== BURST) part = PICTURE
    }
    return part
  }

  /**
   * Line zones of a chain, measured on picture lines (medians): the front porch (picture end to the line sync), the
   * burst after the sync (lines that carry one: none is a black and white signal), and the active line (the line less
   * the blanking from picture end to picture start).
   */
  function measureLineTiming(chain: OutputChain): MeasuredZones {
    const porches: number[] = []
    const bursts: number[] = []
    const blankings: number[] = []
    const parts = measureParts
    const count = parts.length
    for (const line of measureLines) {
      const from = (line - 1) * lineCycles + hSyncCycles - measureBefore
      for (let k = 0; k < count; k++) parts[k] = partAt(chain, from + k)
      const sync = parts.indexOf(SYNC)
      if (sync < 0) continue
      let syncEnd = sync
      while (syncEnd < count && parts[syncEnd] === SYNC) syncEnd++
      let pictureEnd = sync
      while (pictureEnd > 0 && parts[pictureEnd - 1] !== PICTURE) pictureEnd--
      let pictureStart = syncEnd
      while (pictureStart < count && parts[pictureStart] !== PICTURE) pictureStart++
      if (pictureEnd === 0 || pictureStart === count) continue
      let burst = 0
      for (let k = syncEnd; k < pictureStart; k++) if (parts[k] === BURST) burst++
      porches.push(sync - pictureEnd)
      if (burst > 0) bursts.push(burst)
      blankings.push(pictureStart - pictureEnd)
    }
    if (porches.length === 0) return {}
    return {
      'front-porch': median(porches) / ticksPerUs,
      ...bursts.length > 0 && { 'color-burst': median(bursts) / ticksPerUs },
      'active-video': lineUs - median(blankings) / ticksPerUs,
    }
  }

  /**
   * Sync of a chain's frame. Vertical: field syncs at field spacing (the shared separator). Horizontal: the line phase
   * is the median leading-edge offset from 0H (a constant offset only moves the picture); a line holds with a line
   * sync on time (or any valid pulse on the field sync lines); a line sync elsewhere in the capture window is followed
   * instead (displaced line).
   */
  function checkSync(chain: OutputChain): SyncLock {
    const map = syncMap(chain)
    const pulses = framePulses(map)
    const fields = separator.fieldSyncs(pulses, lineUs)
    const spacings = fields.map((field, index) => ((fields[(index + 1) % fields.length].start - field.start + frameUs) % frameUs || frameUs) / lineUs)
    const vertical = fields.length > 0 && spacings.every(separator.fieldSpacingHolds)
    // Measured on whole cycles: a duration on the edge of its tolerance (the source's 52 µs active line) may read a
    // cycle off.
    const notes = separator.compliance(pulses, fields, spacings, measureLineTiming(chain), 1 / ticksPerUs)

    const lines = new Uint8Array(LINES + 1)
    const offsets = new Float32Array(LINES + 1)
    const search = usToCycles(separator.captureUs)
    const offsetList: number[] = []
    for (let line = 1; line <= LINES; line++) {
      const zeroH = (line - 1) * lineCycles + hSyncCycles
      const pulse = findPulse(map, zeroH - search, zeroH + search, minPhasePulse)
      if (pulse) offsetList.push(pulse.edge - zeroH)
    }
    if (offsetList.length < LINES / 2) return { vertical, lines, offsets, notes }
    const phase = offsetList.sort((a, b) => a - b)[offsetList.length >> 1]

    const onTime = usToCycles(ON_TIME_US)
    const kind = (width: number) => separator.classify(width / ticksPerUs)
    for (let line = 1; line <= LINES; line++) {
      const expected = expectedPulse(line, 0)
      const edge = (line - 1) * lineCycles + hSyncCycles + phase
      const pulse = findPulse(map, edge - onTime, edge + onTime)
      const found = pulse ? kind(pulse.width) : 'none'
      if (expected === 'h' ? found === 'h' : found !== 'none' && found !== 'other') lines[line] = LINE_LOCKED
      else if (expected === 'h') {
        const displaced = findPulse(map, edge - search, edge + search, minPhasePulse)
        if (displaced && kind(displaced.width) === 'h') {
          lines[line] = LINE_DISPLACED
          offsets[line] = (displaced.edge - edge) / ticksPerUs
        }
      }
    }
    return { vertical, lines, offsets, notes }
  }

  /** Last sync check per screen: redraws of the same frame (view changes) reuse it. */
  const checks = new Map<string, { chain: OutputChain; lock: SyncLock }>()
  function chainSync(key: string, chain: OutputChain): SyncLock {
    const cached = checks.get(key)
    if (cached && cached.chain.length === chain.length && cached.chain.every((timeline, index) => timeline === chain[index])) return cached.lock
    const lock = checkSync(chain)
    checks.set(key, { chain, lock })
    return lock
  }

  /** Line shift (line fraction) per line: the horizontal AFC pulls the line position towards its sync (0 on time, the
   *  measured offset on a displaced line) by `H_RECAPTURE` per line; a line without a usable sync random-walks. */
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
      shift[line] = driftUs / lineUs
    }
    return shift
  }

  return { chainSync, horizontalDrift }
}
