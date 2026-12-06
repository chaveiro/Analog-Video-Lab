import type { VideoLevels } from '../../board-driver/boardOutput'
import type { LineClass, LineZone, LineZoneSpan } from '../videoDriver'
import { inRanges, lineInSequence, rangeEnd, type CompositeStandard, type Duration, type LineRange } from './compositeStandard'

/**
 * Timing of a composite standard on the lab's source time axis: line / frame lengths in ticks, the horizontal zones,
 * what each line is (field sync, VBI, picture), where the composite sits at sync level, what each point of the clean
 * composite carries, and the levels.
 */
export type CompositeTiming = ReturnType<typeof createCompositeTiming>

/** What the clean composite carries at a point: sync tip, blanking (field sync lines, porches), the burst, black
 *  (active video of lines without picture) or the picture. */
export const CLEAN = { sync: 0, blanking: 1, burst: 2, black: 3, picture: 4 } as const
export type CleanPart = (typeof CLEAN)[keyof typeof CLEAN]

/** The 4 fsc sample grid's sin / cos (4 samples per subcarrier period): grid phase `p` = sample index & 3. */
export const GRID_SIN = [0, 1, 0, -1] as const
export const GRID_COS = [1, 0, -1, 0] as const

export function createCompositeTiming(standard: CompositeStandard) {
  const { lines, lineUs, ticksPerUs } = standard
  const equalizingPulseUs = standard.equalizingPulse.us
  const broadPulseUs = standard.broadPulse.us
  const halfLineUs = lineUs / 2
  /** Ticks a line: whole (PAL 640; NTSC 910, where µs × ticks per µs is a float a hair off it). */
  const lineCycles = Math.round(lineUs * ticksPerUs)
  const frameCycles = lineCycles * lines
  const { colour } = standard
  /** Samples a line on the 4 fsc grid (PAL: 1135); sample k of line L is grid sample (L − 1) × samplesPerLine + k. */
  const samplesPerLine = Math.round(colour.subcarrierPerLine * 4)
  /** The grid sample holding line fraction u. */
  const sampleOf = (u: number) => Math.min(samplesPerLine - 1, Math.floor(u * samplesPerLine))
  /** 4 fsc grid phase of sample k of a line: the subcarrier runs on across lines (PAL: 283.75 periods a line). */
  const phaseOf = (line: number, k: number) => ((line - 1) * samplesPerLine + k) & 3
  /** Sign of V on a line (PAL item 10f: + on odd lines; + on every line without an alternating V). */
  const vSign = (line: number) => (!colour.alternatingV || line & 1 ? 1 : -1)
  const burstAngle = (colour.burstPhaseDeg * Math.PI) / 180
  const burstU = standard.levels.burstAmplitude * Math.cos(burstAngle)
  const burstV = standard.levels.burstAmplitude * Math.sin(burstAngle)
  /** The burst's voltage at sample k of a line: blanking + U sin + V cos at the standard's burst phase (PAL: ±135°). */
  const burstVoltage = (line: number, k: number) => {
    const phase = phaseOf(line, k)
    return standard.levels.blanking + burstU * GRID_SIN[phase] + vSign(line) * burstV * GRID_COS[phase]
  }

  const lineZones: readonly LineZoneSpan[] = (() => {
    let startUs = 0
    return standard.lineTiming.map(({ zone, us }) => {
      const span = { zone, start: startUs / lineUs, end: (startUs + us) / lineUs }
      startUs += us
      return span
    })
  })()
  const zoneSpan = (zone: LineZone) => lineZones.find((span) => span.zone === zone) as LineZoneSpan
  const active = zoneSpan('active-video')
  /** 0H: leading edge of horizontal sync, in µs from the line start. */
  const hSyncUs = zoneSpan('sync-tip').start * lineUs
  /** The line sync (the sync-tip zone): width in µs and the standard's tolerance. */
  const lineSync: Duration = standard.lineTiming.find((each) => each.zone === 'sync-tip') ?? { us: 0 }
  const lineSyncUs = lineSync.us

  /** Pulses of the first field sync: the equalizing pulses right before it, its broad pulses, the equalizing pulses
   *  right after it (one every half line: twice the lines a sequence lasts). */
  const pulsesIn = ([first, last]: LineRange) => Math.round(2 * (rangeEnd(last) - first))
  const lineOf = (position: number) => ((position - 1) % lines + lines) % lines + 1
  const [broads] = standard.fieldSyncSequence
  const before = standard.equalizingSequence.find(([, last]) => broads && lineOf(rangeEnd(last)) === broads[0])
  const after = standard.equalizingSequence.find(([first]) => broads && first === lineOf(rangeEnd(broads[1])))
  const fieldSyncPulses = {
    preEqualizing: before ? pulsesIn(before) : 0,
    broad: broads ? pulsesIn(broads) : 0,
    postEqualizing: after ? pulsesIn(after) : 0,
  }
  const { syncTip, blanking, black, peakWhite } = standard.levels
  /** The levels board circuits and receivers refer to; the sync slice is midway between sync tip and blanking. */
  const levels: VideoLevels = { syncTip, blanking, black, peakWhite, syncSlice: (syncTip + blanking) / 2 }
  const lastZone = lineZones[lineZones.length - 1].zone

  function lineZone(u: number): LineZone {
    for (let index = 0; index < lineZones.length; index++) {
      const span = lineZones[index]
      if (u >= span.start && u < span.end) return span.zone
    }
    return lastZone
  }

  function classifyLine(line: number): LineClass {
    if (lineInSequence(line, standard.equalizingSequence) || lineInSequence(line, standard.fieldSyncSequence)) return 'field-sync'
    if (inRanges(line, standard.vbiLines)) return 'vbi'
    if (inRanges(line, standard.fields)) return 'visible'
    return 'field-blanking'
  }

  // Per-line / per-half-line lookups of the range tables (the signal is evaluated per pixel).
  const lineClasses: LineClass[] = []
  const burstBlanked = new Uint8Array(lines + 2)
  /** Indexed by `2 * line + half` (half = 1 from 0H + half a line). */
  const equalizingHalfLines = new Uint8Array(2 * (lines + 2))
  const fieldSyncHalfLines = new Uint8Array(2 * (lines + 2))
  for (let line = 1; line <= lines; line++) {
    lineClasses[line] = classifyLine(line)
    burstBlanked[line] = inRanges(line, standard.burstBlanking) ? 1 : 0
    for (let half = 0; half < 2; half++) {
      equalizingHalfLines[2 * line + half] = inRanges(line + half / 2, standard.equalizingSequence) ? 1 : 0
      fieldSyncHalfLines[2 * line + half] = inRanges(line + half / 2, standard.fieldSyncSequence) ? 1 : 0
    }
  }

  const lineClass = (line: number): LineClass => lineClasses[line] ?? classifyLine(line)

  /** True while the composite sits at sync tip (horizontal or vertical sync), from the point's µs since 0H and whether
   *  it lies in the sync-tip zone (the horizontal sync outside the field sync lines). */
  function inSyncSince(line: number, sinceSyncUs: number, syncTipZone: boolean): boolean {
    const half = 2 * line + (sinceSyncUs >= halfLineUs ? 1 : 0)
    const equalizing = equalizingHalfLines[half] === 1
    if (!equalizing && fieldSyncHalfLines[half] !== 1) return syncTipZone
    if (sinceSyncUs < 0) return false
    return sinceSyncUs % halfLineUs < (equalizing ? equalizingPulseUs : broadPulseUs)
  }

  /** True while the composite sits at sync tip at (line, u). */
  const inSync = (line: number, u: number): boolean => inSyncSince(line, u * lineUs - hSyncUs, lineZone(u) === 'sync-tip')

  /** Part of the clean composite at a point: at sync level (`inSyncSince`), its line's class, in the burst zone of a
   *  line with burst, in active video. */
  function cleanPart(sync: boolean, type: LineClass, burst: boolean, activeVideo: boolean): CleanPart {
    if (sync) return CLEAN.sync
    if (type === 'field-sync') return CLEAN.blanking
    if (burst) return CLEAN.burst
    if (!activeVideo) return CLEAN.blanking
    return type === 'visible' ? CLEAN.picture : CLEAN.black
  }

  /** Part of the clean composite at (line, u), in line zone `zone`. */
  const cleanPartAt = (line: number, u: number, zone: LineZone = lineZone(u)): CleanPart =>
    cleanPart(inSyncSince(line, u * lineUs - hSyncUs, zone === 'sync-tip'), lineClass(line), zone === 'color-burst' && burstBlanked[line] !== 1, zone === 'active-video')

  /** What the scope cursor is on: the vertical sync pulses, the picture, VBI data or a horizontal zone. */
  function lineZoneName(line: number, u: number): string {
    const position = u * lineUs - hSyncUs >= halfLineUs ? line + 0.5 : line
    if (inRanges(position, standard.equalizingSequence)) return `Field Vertical Equalizing pulses`
    if (inRanges(position, standard.fieldSyncSequence)) return `Field Vertical Synch pulses`
    const type = lineClass(line)
    if (type === 'visible') return 'Visible Image'
    if (type === 'vbi') return 'VBI Data'
    return lineZone(u).replaceAll('-', ' ')
  }

  return {
    standard, lines, lineUs, halfLineUs, ticksPerUs, lineCycles, frameCycles,
    samplesPerLine, sampleOf, phaseOf, vSign, burstVoltage,
    lineZones, active, hSyncUs, lineSync, lineSyncUs, fieldSyncPulses, levels, lineZone, lineClass, inSync, inSyncSince, lineZoneName,
    cleanPart, cleanPartAt, burstBlanked, equalizingHalfLines, fieldSyncHalfLines,
  }
}
