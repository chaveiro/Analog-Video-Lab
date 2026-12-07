import { MAX_WAVE_SLOTS, OUTPUT, fixedVoltage, isFixedOutput, levelPairAt, levelWaveAt, stageVoltage } from '../../board-driver/boardOutput'
import { switchIndexAt, type OutputChain, type OutputTimeline } from '../../board-driver/outputTimeline'
import { clamp } from '../../math'
import type { ColorMode, DisplayMode, FrameContext, LineZone, LineZoneSpan, ReceiverLock } from '../videoDriver'
import { GRID_COS as C, GRID_SIN as S, type CompositeTiming } from './compositeTiming'
import { median, type FieldSync, type SyncPulse, type SyncSeparator } from './syncSeparator'

/**
 * Composite receiver for boards that generate their whole signal (board drivers with `generator`, e.g. the Phasor
 * DACs), and for the source made by the standard's encoder: the TV screen is decoded from the voltage alone, as a
 * colour TV does, instead of from the source raster through board stages.
 *
 * 1. The composite is sampled at 4 × the colour subcarrier (PAL: 17.73 MHz, 1135 samples a line) on the board's own
 *    clock when it runs at that rate (sampling in the middle of its cycles), a whole frame (the snapshot is a
 *    circular buffer of the last frame).
 * 2. Sync separation at the slice level (the shared sync separator): line syncs, broad pulses whose groups start the
 *    fields. A field sync half a line off the line syncs is a second (interlaced) field; a signal whose fields all
 *    start on a line (progressive, e.g. 313-line fields) shows each field on both rows (line doubling).
 * 3. Per line: back-porch clamp (mean over the burst gate), the burst vector (demodulated on the 4-sample grid). The
 *    gate opens a fixed time after the line sync's trailing edge, as a TV's burst gate does, and spans 7 of the
 *    burst's 10 cycles: a burst a little early or late still fills it (a gate wider than the burst would read it
 *    too weak, and ACC would over-saturate the picture). The mean burst of the frame is the subcarrier reference (−U
 *    axis); with an alternating V (PAL) each line's burst says the sign of its V switch; ACC scales chroma so the
 *    burst has its nominal amplitude. Luma has a fixed gain from the clamp (no AGC: a TV's composite input does not
 *    rescale the picture from the sync depth).
 * 4. Luma: [1/2 1 1 1 1/2] / 4 notch (zeros at fsc and 2·fsc). Chroma = composite − luma, demodulated with the
 *    reference (U, ±V), averaged over one subcarrier period, low-passed to about 1 MHz (a TV's U / V bandwidth:
 *    without it, luma edges show as single-pixel rainbow fringes), then (alternating V) the delay line averages each
 *    line with the one before it (what makes Phasor's alternate-line colour trick work).
 *
 * Emulator-only: a model of an ideal decoder, not of a particular TV.
 */

/** Raw view: the line drawn on each screen row; TV view without vertical lock: the line each row shows. */
export type RowLines = { raw: readonly number[]; unlockedTv: (row: number) => number }

/** Where the decoded composite starts: the chain's last generator stage (then the stages after it), or a frame of the
 *  standard encoder's source composite on the 4 fsc grid (then every stage of the chain). */
export type ReceiverHead = { readonly generator: number } | { readonly encoded: Float32Array }

/** Luma notch taps over n-2..n+2. */
const LUMA_EDGE = 0.125
const LUMA_MIDDLE = 0.25
/** Burst gate / clamp window: 28 samples (7 subcarrier periods), centred on the standard's burst (the Phasor's,
 *  0.4 µs early and 2.3 µs long, still fills it). */
const BURST_SAMPLES = 28
/** U / V low-pass at half rate (every other sample): [1 4 6 4 1] / 16, then linear interpolation. With the one-period
 *  demodulation about 1 MHz (−3 dB), a TV's U / V bandwidth; computing U / V on every sample would only add work. */
const CHROMA_SCALE = 1 / 16
/** Colour killer: weaker bursts (volts) or fewer lines with burst. */
const MIN_BURST = 0.02
const MIN_BURST_LINES = 50
const ACC_RANGE = [0.25, 4] as const
/** A field sync group starting this soon after the frame's seam may be the tail of one cut by it. */
const SEAM_GROUP_LINES = 4
/** A repeating frame (the encoded source) is decoded from this many lines after a field sync's first broad pulse: in
 *  the vertical blanking interval of either field (after the post-equalizing pulses, before the picture, a quarter
 *  line off any line sync; PAL line 10, NTSC line 13), so its ends split no sync group and no picture line. */
const ENCODED_START_LINES = 9.25
/** Line timing check: the burst length is measured on every this many lines with burst, searched this long after
 *  the line sync's trailing edge (also where a burst the gate misses is searched for), at most to where the
 *  standard's picture starts (PAL 5.8 µs after the sync, NTSC 4.7 µs: its picture's colour is no burst). */
const MEASURE_EVERY_LINES = 24
const BURST_SEARCH_US = 5
/** Lines whose gate misses the burst are searched only if the frame has colour at the gates, or if a probe of every
 *  this many of them finds a burst (a burst displaced on whole blocks of lines, e.g. early line syncs). */
const SEARCH_PROBE = 8
/** Back porch samples farther than this (volts) from the blanking level the sync tip implies (the standard's sync
 *  depth above it) are no porch level and no burst (e.g. a board's pulse there): the clamp and the burst gate skip them. */
const PORCH_RANGE_V = 0.25

/**
 * Burst length (samples) between `from` and `to`: samples whose subcarrier amplitude over one period (n..n+3) is above
 * `threshold` (half the line's burst amplitude), plus one for the window's edges.
 */
function burstLength(voltage: Float32Array, from: number, to: number, threshold: number): number {
  let count = 0
  for (let n = from; n < to; n++) {
    if (Math.hypot(voltage[n] - voltage[n + 2], voltage[n + 1] - voltage[n + 3]) / 2 > threshold) count++
  }
  return count ? count + 1 : 0
}

type Field = FieldSync

type Decoded = {
  chain: OutputChain
  /** The encoded source frame decoded (null: a generator stage). */
  encoded: Float32Array | null
  /** Encoded frame: the frame sample at the start of `voltage` (the frame repeats: decoding starts in the vertical
   *  blanking, `ENCODED_START_LINES` after a field sync). */
  rotation: number
  count: number
  /** Sample period and first sample time (source cycles). */
  period: number
  first: number
  voltage: Float32Array
  luma: Float32Array
  chromaU: Float32Array
  chromaV: Float32Array
  /** Scratch: chroma times the sample grid's sin + cos. */
  signed: Float32Array
  /** The composite through the luma notch (the chroma trap), at full precision: worked out once per frame for the
   *  sync separator and the luma (the two samples at each end: the composite). */
  notch: Float64Array
  /** H-sync lines: 0H (sample position), clamp level, in time order. */
  lineStarts: Float64Array
  lineClamps: Float32Array
  lineCount: number
  clampLevel: number
  fields: Field[]
  /** Fields the TV view shows on even / odd rows (undefined without vertical hold). */
  even: Field | undefined
  odd: Field | undefined
  /** Luma and chroma decoded over the whole frame (raw view, rolling picture), or only the shown fields' lines. */
  full: boolean
  /** Sample position of the frame's seam (-1: unknown). */
  seam: number
  vertical: boolean
  /** Where the signal departs from the standard's tolerances. */
  notes: string[]
}

export function createCompositeReceiver(timing: CompositeTiming, separator: SyncSeparator) {
  const { standard, lineCycles, frameCycles, ticksPerUs: cyclesPerUs, hSyncUs, active } = timing
  const { syncSlice } = timing.levels
  const { levels } = standard
  const { alternatingV } = standard.colour
  const { rV, gU, gV, bU } = standard.colour.matrix
  const [pictureFirstLine, pictureLastLine] = standard.fields[0]
  /** Line the field sync's broad pulses start on (a found field sync's `start`): PAL 1, NTSC 4 (after 3 H of
   *  equalizing pulses). Picture lines are counted from it. */
  const fieldSyncLine = standard.fieldSyncSequence[0][0]
  const { samplesPerLine } = timing
  const nominalPeriod = lineCycles / samplesPerLine
  const zone = (name: LineZone) => timing.lineZones.find((span) => span.zone === name) as LineZoneSpan
  /** Middle of the standard's burst, µs after the line sync's trailing edge. */
  const burstMiddleUs = ((zone('color-burst').start + zone('color-burst').end) / 2 - zone('sync-tip').end) * timing.lineUs
  /** Burst search window after the sync's trailing edge: `BURST_SEARCH_US`, within the back porch. */
  const burstSearchUs = Math.min(BURST_SEARCH_US, (active.start - zone('sync-tip').end) * timing.lineUs)
  const cache = new Map<string, Decoded>()

  /**
   * Composite of the chain from its head on, sampled into `decoded.voltage` in time order. A generator stage: the
   * snapshot is a circular buffer whose seam is where it ends, so sample 0 is the oldest data (just after the seam,
   * one frame earlier) and the last sample the newest (just before it). One sample per board clock cycle, with no
   * break in time: the subcarrier phase of the 4-sample grid holds over the whole frame (cut at the frame's start
   * instead, the part before and the part after the cut lie on grids up to 270° apart, and the burst reference of the
   * frame mixes them). The encoded source: its samples, already on the nominal grid from the frame's start.
   */
  function sample(chain: OutputChain, head: ReceiverHead, decoded: Decoded) {
    if ('encoded' in head) {
      sampleEncoded(head.encoded, decoded)
      applyStages(chain, decoded)
      return
    }
    const { generator } = head
    const source = chain[generator]
    const clock = source.clock
    const period = clock && Math.abs(clock.period / nominalPeriod - 1) < 1e-3 ? clock.period : nominalPeriod
    // On the board clock: samples mid-cycle. Off it (e.g. a 20 MHz board on the 4 × fsc grid): a grid fixed in the
    // frame, not one anchored where the snapshot was taken (each snapshot would sample the picture up to a sample to
    // one side or the other: the picture jumped sideways).
    const grid = (clock && period === clock.period ? clock.origin : 0) + period / 2
    const seam = source.seam
    // Time of sample 0 (frame cycles; negative: the previous frame, before the seam) and the end of the samples.
    const first = seam === undefined
      ? (((grid % period) + period) % period)
      : grid + Math.ceil((seam - frameCycles - grid) / period) * period
    const end = seam === undefined ? frameCycles : seam
    const count = Math.max(0, Math.ceil((end - first) / period))
    allocate(decoded, count)
    decoded.period = period
    decoded.first = first
    const { voltage } = decoded
    /** Frame time (0..frameCycles) of sample n. */
    const frameTime = (n: number) => {
      const time = first + n * period
      return time < 0 ? time + frameCycles : time
    }
    // The generator stage, switch by switch over each run of increasing frame time (before the seam's wrap, after
    // it): a DC level fills its samples, a level pair alternates on its period, a level wave steps through its slots.
    const { at, codes, levels: switchLevels, pair, wave } = source
    const switches = at.length
    /** Samples n0..n1 at frame times frameTime(n0) + (n − n0) · period. */
    const fill = (n0: number, n1: number) => {
      if (switches === 0) {
        voltage.fill(levels.black, n0, n1)
        return
      }
      const t0 = frameTime(n0)
      // Switch active at t0 (-1: before the first switch, the output holds the frame's last one).
      let index = switchIndexAt(at, t0)
      let n = n0
      while (n < n1) {
        const next = index + 1 < switches ? n0 + Math.ceil((at[index + 1] - t0) / period) : n1
        const stop = Math.min(n1, Math.max(n, next))
        const current = index < 0 ? switches - 1 : index
        const code = codes[current]
        if (code === OUTPUT.levelPair && pair) {
          const cycle = pair.periods[current]
          const origin = pair.origins[current]
          const duty = pair.duties[current]
          const high = switchLevels[current]
          const low = pair.levels[current]
          // The pair's phase (fraction of its period, as `levelPairAt`) advances by a fixed step per sample (the
          // samples sit mid-cycle, far from the level changes, so the additions' rounding cannot move one).
          const step = period / cycle
          let phase = (t0 + (n - n0) * period - origin) / cycle
          phase -= Math.floor(phase)
          for (; n < stop; n++) {
            voltage[n] = phase < duty ? high : low
            phase += step
            if (phase >= 1) phase -= Math.floor(phase)
          }
        } else if (code === OUTPUT.levelWave && wave) {
          const cycle = wave.periods[current]
          const slots = wave.slots[current]
          const base = current * MAX_WAVE_SLOTS
          // As the pair: the slot position (0..slots) advances by a fixed step per sample.
          const step = (period / cycle) * slots
          let phase = (t0 + (n - n0) * period - wave.origins[current]) / cycle
          phase = (phase - Math.floor(phase)) * slots
          for (; n < stop; n++) {
            voltage[n] = wave.levels[base + Math.min(slots - 1, Math.floor(phase))]
            phase += step
            if (phase >= slots) phase -= slots * Math.floor(phase / slots)
          }
        } else {
          voltage.fill(isFixedOutput(code) ? fixedVoltage(code, switchLevels[current], levels) : levels.black, n, stop)
          n = stop
        }
        index++
      }
    }
    const wrap = first < 0 ? Math.min(count, Math.ceil(-first / period)) : 0
    if (wrap > 0) fill(0, wrap)
    fill(wrap, count)
    applyStages(chain.slice(generator + 1), decoded)
  }

  /** Room for `count` samples. */
  function allocate(decoded: Decoded, count: number) {
    if (decoded.voltage.length < count) {
      decoded.voltage = new Float32Array(count)
      decoded.luma = new Float32Array(count)
      decoded.chromaU = new Float32Array(count)
      decoded.chromaV = new Float32Array(count)
    }
    if (decoded.notch.length < count) decoded.notch = new Float64Array(count)
    decoded.count = count
  }

  /** The encoded source frame from sample `decoded.rotation` on (wrapping round): sample n of the buffer at
   *  (rotation + n + ½) nominal periods from the frame's start. */
  function sampleEncoded(encoded: Float32Array, decoded: Decoded) {
    const rotation = decoded.rotation % encoded.length
    allocate(decoded, encoded.length)
    decoded.period = nominalPeriod
    decoded.first = (rotation + 0.5) * nominalPeriod
    decoded.voltage.set(encoded.subarray(rotation))
    decoded.voltage.set(encoded.subarray(0, rotation), encoded.length - rotation)
  }

  /** Board stages after the head (a level, a level pair, the composite passed or mirrored) on the sampled composite. */
  function applyStages(stages: OutputChain, decoded: Decoded) {
    if (stages.length === 0) return
    const { count, voltage, period, first } = decoded
    const frameTime = (n: number) => {
      const time = first + n * period
      return time < 0 ? time + frameCycles : time >= frameCycles ? time - frameCycles : time
    }
    const cursors = new Int32Array(stages.length).fill(-1)
    let previous = -Infinity
    for (let sample = 0; sample < count; sample++) {
      const time = frameTime(sample)
      // Past the seam's wrap the frame time starts again.
      if (time < previous) cursors.fill(-1)
      previous = time
      let value = voltage[sample]
      for (let stage = 0; stage < stages.length; stage++) {
        const timeline: OutputTimeline = stages[stage]
        const { at } = timeline
        if (at.length === 0) continue
        let index = cursors[stage]
        while (index + 1 < at.length && at[index + 1] <= time) index++
        cursors[stage] = index
        const current = index < 0 ? at.length - 1 : index
        const code = timeline.codes[current]
        const pairs = timeline.pair
        const waves = timeline.wave
        value = code === OUTPUT.levelPair && pairs
          ? levelPairAt(time, pairs.origins[current], pairs.periods[current], pairs.duties[current], timeline.levels[current], pairs.levels[current])
          : code === OUTPUT.levelWave && waves
            ? levelWaveAt(time, waves.origins[current], waves.periods[current], waves.slots[current], waves.levels, current * MAX_WAVE_SLOTS)
            : stageVoltage(code, timeline.levels[current], value, levels)
      }
      voltage[sample] = value
    }
  }

  /** Sync separation as a TV's: the composite through the chroma trap (the luma notch, which keeps a clean edge on
   *  its sample) and sliced half the standard's sync depth above its sync tip (the separator's coupling capacitor
   *  charges to the tip; never below the standard's slice level): every pulse below it; line syncs start the lines
   *  (with their trailing edges, where the burst gate opens after). A board that keeps its colour carrier on through
   *  the sync (the avr-ntsc's burst) has sync tips above the standard's. */
  function separateSyncs(decoded: Decoded) {
    const { count, period, voltage, notch } = decoded
    const pulses: SyncPulse[] = []
    const starts: number[] = []
    const syncEnds: number[] = []
    const samplesToUs = period / cyclesPerUs
    // The luma notch, once for the whole frame (the luma reuses it).
    for (let n = 0; n < Math.min(2, count); n++) notch[n] = voltage[n]
    for (let n = 2; n < count - 2; n++) {
      notch[n] = LUMA_EDGE * (voltage[n - 2] + voltage[n + 2]) + LUMA_MIDDLE * (voltage[n - 1] + voltage[n] + voltage[n + 1])
    }
    for (let n = Math.max(2, count - 2); n < count; n++) notch[n] = voltage[n]
    let tip = Infinity
    // The tip over the filtered samples only: the unfiltered ones at the buffer's ends (where the snapshot's seam
    // falls) may be a carrier trough on the sync (avr-ntsc), which set a lower slice and moved every line start.
    for (let n = 2; n < count - 2; n++) if (notch[n] < tip) tip = notch[n]
    if (tip === Infinity) for (let n = 0; n < count; n++) if (notch[n] < tip) tip = notch[n]
    const slice = Math.max(syncSlice, tip + (syncSlice - levels.syncTip))
    let lowFrom = -1
    let previous = notch[0]
    for (let n = 1; n < count; n++) {
      const value = notch[n]
      const low = value < slice
      if (low && previous >= slice) lowFrom = n
      else if (!low && lowFrom >= 0 && previous < slice) {
        const pulse = { at: lowFrom, width: (n - lowFrom) * samplesToUs }
        pulses.push(pulse)
        if (separator.classify(pulse.width) === 'h') {
          starts.push(lowFrom)
          syncEnds.push(n)
        }
        lowFrom = -1
      }
      previous = value
    }
    return { pulses, starts, syncEnds }
  }

  /** Rotation that starts an encoded frame `ENCODED_START_LINES` after a field sync found in it, the first field's
   *  when there is one (the current rotation when it does already: such a field sync that far before the end, or when
   *  none is found). After the first field, the frame's own end (where a repeated frame's subcarrier jumps: NTSC half
   *  a cycle, PAL three quarters) falls after both pictures, not between them (one field's chroma would invert). */
  function encodedRotation(decoded: Decoded, fields: Field[]): number {
    const offset = ENCODED_START_LINES * samplesPerLine
    const candidates = fields.some((field) => !field.second) ? fields.filter((field) => !field.second) : fields
    const [anchor] = candidates
    if (!anchor || candidates.some((field) => Math.abs(field.start + offset - decoded.count) <= samplesPerLine)) return decoded.rotation
    return (decoded.rotation + Math.round(anchor.start + offset)) % decoded.count
  }

  /**
   * Decode the chain's frame. Sync, fields, clamp and burst are worked out over the whole frame; luma and chroma
   * (most of the work) only over the picture lines of the fields the TV view shows unless `full` (the raw view and a
   * picture without vertical hold use every line): half the frame for progressive fields, shown on both rows.
   */
  function decode(key: string, chain: OutputChain, head: ReceiverHead, full: boolean): Decoded {
    const encoded = 'encoded' in head ? head.encoded : null
    const cached = cache.get(key)
    if (cached && (cached.full || !full) && cached.encoded === encoded && cached.chain.length === chain.length
      && cached.chain.every((timeline, index) => timeline === chain[index])) return cached
    const decoded: Decoded = cached ?? {
      chain, encoded, rotation: 0, count: 0, period: nominalPeriod, first: 0,
      voltage: new Float32Array(0), luma: new Float32Array(0), chromaU: new Float32Array(0), chromaV: new Float32Array(0),
      signed: new Float32Array(0), notch: new Float64Array(0),
      lineStarts: new Float64Array(0), lineClamps: new Float32Array(0), lineCount: 0, clampLevel: levels.blanking,
      fields: [], even: undefined, odd: undefined, full: false, seam: -1, vertical: false, notes: [],
    }
    decoded.chain = chain
    decoded.encoded = encoded
    cache.set(key, decoded)

    // Fields (the shared separator). A snapshot's samples run from the oldest to the newest data, the seam at both
    // ends: a group at the very start may be the tail of a group that started before, so it does not start a field.
    // An encoded frame repeats: when a sync group may be split by its ends, it is decoded again from the vertical
    // blanking after a field sync (the rotation is kept for the next frames).
    decoded.seam = 'encoded' in head || chain[head.generator].seam === undefined ? -1 : 0
    const afterSeam = (position: number) => decoded.seam >= 0 ? (((position - decoded.seam) % decoded.count) + decoded.count) % decoded.count : Infinity
    const fieldsOf = (pulses: SyncPulse[]) => separator.fieldSyncs(pulses, samplesPerLine, (start) => afterSeam(start) >= SEAM_GROUP_LINES * samplesPerLine)
    sample(chain, head, decoded)
    let { pulses, starts, syncEnds } = separateSyncs(decoded)
    decoded.fields = fieldsOf(pulses)
    if (encoded) {
      const rotation = encodedRotation(decoded, decoded.fields)
      if (rotation !== decoded.rotation) {
        decoded.rotation = rotation
        sample(chain, head, decoded)
        ;({ pulses, starts, syncEnds } = separateSyncs(decoded))
        decoded.fields = fieldsOf(pulses)
      }
    }
    const { count, period, voltage, luma, chromaU, chromaV } = decoded
    const usToSamples = (us: number) => (us * cyclesPerUs) / period

    const lineCount = starts.length
    if (decoded.lineStarts.length < lineCount) {
      decoded.lineStarts = new Float64Array(lineCount)
      decoded.lineClamps = new Float32Array(lineCount)
    }
    const { lineStarts, lineClamps } = decoded
    for (let index = 0; index < lineCount; index++) lineStarts[index] = starts[index]
    decoded.lineCount = lineCount

    // Vertical hold: field syncs at field spacing (two fields on either side of the seam are not compared).
    const fields = decoded.fields
    const spacings = fields.flatMap((field, index) => {
      if (index === 0) return []
      const previous = fields[index - 1].start
      return afterSeam(field.start) < field.start - previous ? [] : [(field.start - previous) / samplesPerLine]
    })
    decoded.vertical = fields.length > 0 && spacings.every(separator.fieldSpacingHolds)

    // Fields shown: the frame is a circular buffer, so a field whose picture runs past its end (the seam) mixes two
    // moments (and breaks the delay line there): fields clear of it come first. An encoded frame repeats: no field is
    // cut, a picture running past the end goes on at the start. Interlaced: the first and the second field;
    // progressive (fields of one kind): the same field on both rows (line doubling).
    const linesToSamples = lineCycles / period
    const pictureSpan = (pictureLastLine - fieldSyncLine + 1) * linesToSamples
    const cut = (field: Field) => !encoded && (decoded.seam < 0 ? field.start + pictureSpan >= count : field.start + pictureSpan > count)
    const clear = (list: Field[]) => [...list].sort((a, b) => Number(cut(a)) - Number(cut(b)))
    const firstFields = clear(fields.filter((field) => !field.second))
    const secondFields = clear(fields.filter((field) => field.second))
    const fieldOf = (second: boolean) => {
      if (!decoded.vertical) return undefined
      if (second && secondFields.length) return secondFields[0]
      if (!second && firstFields.length) return firstFields[0]
      return (firstFields.length ? firstFields : secondFields)[0]
    }
    decoded.even = fieldOf(false)
    decoded.odd = fieldOf(true)

    // Sample ranges to decode luma and chroma over: the picture lines of the shown fields (from one line before, for
    // the delay line), or the whole frame.
    const shown = [...new Set([decoded.even, decoded.odd])].filter((field): field is Field => field !== undefined)
    decoded.full = full || shown.length === 0 || shown.some(cut)
    const ranges: [number, number][] = decoded.full ? [[0, count]] : shown
      .flatMap((field): [number, number][] => {
        let from = Math.max(0, Math.floor(field.start + (pictureFirstLine - fieldSyncLine - 2 + (field.second ? 0.5 : 0)) * linesToSamples))
        let to = Math.ceil(field.start + (pictureLastLine - fieldSyncLine + 2) * linesToSamples)
        if (!encoded) return [[from, Math.min(count, to)]]
        // A repeating frame: the picture goes on at the start.
        if (from >= count) {
          from -= count
          to -= count
        }
        return to <= count ? [[from, to]] : [[from, count], [0, to - count]]
      })
      .sort((a, b) => a[0] - b[0])
      .reduce<[number, number][]>((merged, range) => {
        const last = merged[merged.length - 1]
        if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1])
        else merged.push(range)
        return merged
      }, [])

    // Luma notch (the two samples at each end keep the composite), and chroma (composite − luma) times the sample
    // grid's sin + cos: on the 4-sample grid only one of them is non-zero (sin on odd samples, cos on even ones).
    if (decoded.signed.length < count) decoded.signed = new Float32Array(count)
    const { signed, notch } = decoded
    luma.set(voltage.subarray(0, Math.min(2, count)))
    for (const [from, to] of ranges) {
      signed.fill(0, from, to)
      for (let n = Math.max(2, from); n < Math.min(count - 2, to); n++) {
        const value = notch[n]
        luma[n] = value
        signed[n] = (n & 2 ? value - voltage[n] : voltage[n] - value)
      }
    }
    for (let n = Math.max(2, count - 2); n < count; n++) luma[n] = voltage[n]

    // Per line: clamp, burst (the gate: centred on where the standard puts the burst after the sync's trailing edge;
    // a burst it misses, behind a line sync early or late, is searched for over the back porch).
    const gateFrom = usToSamples(burstMiddleUs) - BURST_SAMPLES / 2
    const burstQ = new Float64Array(lineCount)
    const burstI = new Float64Array(lineCount)
    let refQ = 0
    let refI = 0
    let amplitude = 0
    let burstLines = 0
    /** Burst lengths (samples) of every `MEASURE_EVERY_LINES`th line with burst, for the compliance check. */
    const burstSamples: number[] = []
    const burstSearch = Math.round(usToSamples(burstSearchUs))
    /** Level and burst vector of the window of `BURST_SAMPLES` from `from`, over its samples within
     *  `PORCH_RANGE_V` of `porch` (a pulse a board puts in the back porch is no porch level and no burst); `porch`
     *  itself when too few are. */
    const gate = { level: 0, q: 0, i: 0 }
    const readGate = (from: number, porch: number) => {
      let sum = 0
      let kept = 0
      for (let n = from; n < from + BURST_SAMPLES; n++) {
        if (Math.abs(voltage[n] - porch) > PORCH_RANGE_V) continue
        sum += voltage[n]
        kept++
      }
      const level = kept * 2 >= BURST_SAMPLES ? sum / kept : porch
      let q = 0
      let i = 0
      for (let n = from; n < from + BURST_SAMPLES; n++) {
        if (Math.abs(voltage[n] - porch) > PORCH_RANGE_V) continue
        const chroma = voltage[n] - level
        q += chroma * S[n & 3]
        i += chroma * C[n & 3]
      }
      gate.level = level
      gate.q = q * (2 / BURST_SAMPLES)
      gate.i = i * (2 / BURST_SAMPLES)
    }
    const porchAboveSync = levels.blanking - levels.syncTip
    /** Back porch (blanking) level each line's sync tip implies (the standard's sync depth above it), for the burst
     *  gate and search. */
    const linePorches = new Float64Array(lineCount)
    /** Lines whose gate found no burst. */
    const missed: number[] = []
    for (let line = 0; line < lineCount; line++) {
      const from = Math.round(syncEnds[line] + gateFrom)
      if (from + BURST_SAMPLES > count) {
        lineClamps[line] = levels.blanking
        continue
      }
      let tip = 0
      for (let n = lineStarts[line]; n < syncEnds[line]; n++) tip += voltage[n]
      const porch = tip / Math.max(1, syncEnds[line] - lineStarts[line]) + porchAboveSync
      linePorches[line] = porch
      readGate(from, porch)
      // Clamp: the back porch.
      lineClamps[line] = gate.level
      burstQ[line] = gate.q
      burstI[line] = gate.i
      if (Math.hypot(gate.q, gate.i) <= MIN_BURST) missed.push(line)
    }
    /** The burst a line's gate missed, searched for over its back porch (its strongest window); true if found. */
    const searchBurst = (line: number) => {
      const porch = linePorches[line]
      let best = Math.round(syncEnds[line] + gateFrom)
      let bestSize = 0
      const last = Math.min(count, syncEnds[line] + burstSearch) - BURST_SAMPLES
      for (let start = syncEnds[line]; start <= last; start += 2) {
        readGate(start, porch)
        const size = Math.hypot(gate.q, gate.i)
        if (size > bestSize) {
          bestSize = size
          best = start
        }
      }
      readGate(best, porch)
      burstQ[line] = gate.q
      burstI[line] = gate.i
      return Math.hypot(gate.q, gate.i) > MIN_BURST
    }
    // Searched when the frame is in colour at the gates, or when a probe of every `SEARCH_PROBE`th missed line finds a
    // burst: a frame without one (black and white) skips the search, whose result would be the colour killer anyway.
    if (lineCount - missed.length >= MIN_BURST_LINES || missed.some((line, index) => index % SEARCH_PROBE === 0 && searchBurst(line))) {
      for (const line of missed) searchBurst(line)
    }
    for (let line = 0; line < lineCount; line++) {
      const q = burstQ[line]
      const i = burstI[line]
      const size = Math.hypot(q, i)
      if (size > MIN_BURST) {
        refQ += q
        refI += i
        amplitude += size
        burstLines++
        if (line % MEASURE_EVERY_LINES === 0) burstSamples.push(burstLength(voltage, syncEnds[line], Math.min(count - 4, syncEnds[line] + burstSearch), size / 2))
      }
    }
    // Durations are measured in whole samples: within a sample period of a tolerance is not reported.
    decoded.notes = separator.compliance(pulses, fields, spacings,
      burstSamples.length ? { 'color-burst': median(burstSamples) / usToSamples(1) } : {}, period / cyclesPerUs)
    const clamps = Array.from(lineClamps.subarray(0, lineCount)).sort((a, b) => a - b)
    decoded.clampLevel = clamps.length ? clamps[clamps.length >> 1] : levels.blanking

    // Chroma: reference = −(mean burst), U / V per line, low-pass, the delay line.
    for (const [from, to] of ranges) {
      chromaU.fill(0, from, to)
      chromaV.fill(0, from, to)
    }
    /** A line to decode: it starts in one of the ranges. */
    const inRanges = (sample: number) => ranges.some(([from, to]) => sample >= from && sample < to)
    const refSize = Math.hypot(refQ, refI)
    if (burstLines >= MIN_BURST_LINES && refSize > 0) {
      const rotQ = -refQ / refSize
      const rotI = refI / refSize
      const acc = clamp(levels.burstAmplitude / (amplitude / burstLines), ACC_RANGE[0], ACC_RANGE[1])
      // Volts of U / V → luminance units (the picture range = 1).
      const gain = acc / (levels.peakWhite - levels.black)
      const before = Math.round(usToSamples(hSyncUs))
      /** Per line at half rate (every other sample), with two zeros at each end for the low-pass: demodulated U / V,
       *  and the low-passed values before the delay line (`current`; `previous`: the line before). */
      const points = (samplesPerLine >> 1) + 1
      const rawU = new Float32Array(points + 4)
      const rawV = new Float32Array(points + 4)
      let previousU = new Float32Array(points)
      let previousV = new Float32Array(points)
      let currentU = new Float32Array(points)
      let currentV = new Float32Array(points)
      let previousStart = -Infinity
      for (let line = 0; line < lineCount; line++) {
        const start = lineStarts[line] - before
        const end = Math.min(count - 2, start + samplesPerLine, line + 1 < lineCount ? lineStarts[line + 1] - before : Infinity)
        if (start < 2 || !inRanges(start)) continue
        // V switch from the line's own burst (+V: burst at +135°).
        const sign = !alternatingV || burstQ[line] * rotI + burstI[line] * rotQ >= 0 ? 1 : -1
        const delayed = alternatingV && Math.abs(start - previousStart - samplesPerLine) <= 2
        const length = end - start
        const half = (length + 1) >> 1
        // Demodulate samples start, start + 2, … (stored from index 2): one subcarrier period around n (n-1..n+2) on
        // the sample grid, sin terms on odd samples (the points of a line are all odd or all even). The period slides
        // two samples a point.
        rawU[0] = rawU[1] = rawV[0] = rawV[1] = 0
        rawU.fill(0, half + 2)
        rawV.fill(0, half + 2)
        const odd = start & 1
        let before1 = signed[start - 1]
        let at0 = signed[start]
        for (let m = 0; m < half; m++) {
          const n = start + 2 * m
          const after1 = signed[n + 1]
          const after2 = signed[n + 2]
          const q = 0.5 * (odd ? at0 + after2 : before1 + after1)
          const i = 0.5 * (odd ? before1 + after1 : at0 + after2)
          rawU[m + 2] = (q * rotQ - i * rotI) * gain
          rawV[m + 2] = (q * rotI + i * rotQ) * gain * sign
          before1 = after1
          at0 = after2
        }
        // One pass: low-pass (the five taps slide in registers), delay line, and every sample: the half-rate value
        // at n, the mean of it and the next one at n + 1 (written one point behind).
        let u0 = rawU[0], u1 = rawU[1], u2 = rawU[2], u3 = rawU[3]
        let v0 = rawV[0], v1 = rawV[1], v2 = rawV[2], v3 = rawV[3]
        let lastU = 0
        let lastV = 0
        for (let m = 0; m < half; m++) {
          const u4 = rawU[m + 4]
          const v4 = rawV[m + 4]
          const lowU = (u0 + u4 + 4 * (u1 + u3) + 6 * u2) * CHROMA_SCALE
          const lowV = (v0 + v4 + 4 * (v1 + v3) + 6 * v2) * CHROMA_SCALE
          currentU[m] = lowU
          currentV[m] = lowV
          const outU = Math.fround(delayed ? (lowU + previousU[m]) / 2 : lowU)
          const outV = Math.fround(delayed ? (lowV + previousV[m]) / 2 : lowV)
          if (m > 0) {
            const n = start + 2 * m - 2
            chromaU[n] = lastU
            chromaV[n] = lastV
            chromaU[n + 1] = (lastU + outU) / 2
            chromaV[n + 1] = (lastV + outV) / 2
          }
          lastU = outU
          lastV = outV
          u0 = u1; u1 = u2; u2 = u3; u3 = u4
          v0 = v1; v1 = v2; v2 = v3; v3 = v4
        }
        if (half > 0) {
          const n = start + 2 * half - 2
          chromaU[n] = lastU
          chromaV[n] = lastV
          if (2 * half - 1 < length) {
            chromaU[n + 1] = lastU
            chromaV[n + 1] = lastV
          }
        }
        ;[previousU, currentU] = [currentU, previousU]
        ;[previousV, currentV] = [currentV, previousV]
        previousStart = start
      }
    }
    return decoded
  }

  /** Index of the H-sync line nearest sample position `at` within `range` samples, or -1. */
  function nearestLine(decoded: Decoded, at: number, range: number): number {
    const { lineStarts, lineCount } = decoded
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

  /**
   * Draw a chain from its head (`ReceiverHead`). TV view: fields from their field syncs, lines from their line syncs
   * (H flywheel where one is missing), the active part of the line; raw view: the frame as it is, every line. Returns
   * the vertical lock of the TV view.
   */
  function drawFrame(
    ctx: FrameContext,
    chain: OutputChain,
    head: ReceiverHead,
    displayMode: DisplayMode,
    colorMode: ColorMode,
    key: string,
    rows: RowLines,
  ): ReceiverLock | null {
    const decoded = decode(key, chain, head, displayMode !== 'tv')
    const { width, height } = ctx.canvas
    const image = ctx.createImageData(width, height)
    const out = new Int32Array(image.data.buffer, image.data.byteOffset, width * height)
    const tv = displayMode === 'tv'
    const color = colorMode === 'color'
    const { count, period, first, voltage, luma, chromaU, chromaV, lineStarts, lineClamps } = decoded
    const samplesPerUs = cyclesPerUs / period
    /** Sample position of frame time `time` (cycles), whatever the frame's seam. */
    const positionOf = (time: number) => ((((time - first) % frameCycles) + frameCycles) % frameCycles) / period
    const pictureLines = pictureLastLine - pictureFirstLine + 1
    const rowCount = tv ? 2 * pictureLines : rows.raw.length
    const screenRow = (row: number) => Math.floor((row / rowCount) * height)
    const uStart = tv ? active.start : 0
    const uSpan = tv ? active.end - active.start : 1
    const fullScale = levels.peakWhite - levels.syncTip
    // Columns: samples from 0H (TV) or from the line start (raw).
    const columns = new Int32Array(width)
    for (let x = 0; x < width; x++) {
      const us = (uStart + ((x + 0.5) / width) * uSpan) * (lineCycles / cyclesPerUs)
      columns[x] = Math.round((tv ? us - hSyncUs : us) * samplesPerUs)
    }
    // Shown level (0..255) = (signal − offset) · scale: TV view from the line's clamp, raw view the volts;
    // chroma (luminance units) times `chromaScale`. B&W raw view plots the composite itself.
    const brightness = tv ? 255 / (levels.peakWhite - levels.black) : 255 / fullScale
    const chromaScale = tv ? 255 : (255 * (levels.peakWhite - levels.black)) / fullScale
    const signal = !tv && !color ? voltage : luma
    /** Picture black above the clamped back porch: the standard's set-up (NTSC 7.5 IRE; PAL none). */
    const setup = levels.black - levels.blanking
    const evenField = decoded.even
    const oddField = decoded.odd
    const capture = separator.captureUs * samplesPerUs
    // Without vertical hold the line oscillator still locks: any line sync within half a line.
    const freeCapture = (lineCycles / period) / 2
    /** Last drawn row: line start, clamp level and screen row (a row showing the same line is a copy of it). */
    let drawnStart = NaN
    let drawnBlack = NaN
    let drawnY = -1

    for (let row = 0; row < rowCount; row++) {
      const y0 = screenRow(row)
      const y1 = Math.min(height, Math.max(y0 + 1, screenRow(row + 1)))
      if (row + 1 < rowCount && screenRow(row + 1) === y0 && Math.min(height, Math.max(y0 + 1, screenRow(row + 2))) >= y1) continue
      const rowStart = y0 * width
      // Line start (sample position of 0H, or of the line start in raw view) and its clamp level.
      let base: number
      let black = tv ? decoded.clampLevel + setup : levels.syncTip
      if (tv) {
        let predicted: number
        const field = row & 1 ? oddField : evenField
        if (field) {
          const line = pictureFirstLine + (row >> 1)
          predicted = field.start + (line - fieldSyncLine + (field.second ? 0.5 : 0)) * (lineCycles / period)
          // A repeating (encoded) frame: the field's later lines go on at its start.
          if (decoded.encoded && predicted >= count) predicted -= count
        } else {
          predicted = positionOf((rows.unlockedTv(row) - 1) * lineCycles + hSyncUs * cyclesPerUs)
        }
        const nearest = nearestLine(decoded, predicted, field ? capture : freeCapture)
        base = nearest >= 0 ? lineStarts[nearest] : predicted
        if (nearest >= 0) black = lineClamps[nearest] + setup
      } else {
        base = positionOf((rows.raw[row] - 1) * lineCycles)
      }
      const start = Math.round(base)
      // Line-doubled (progressive) fields: both rows show the same line.
      if (start === drawnStart && black === drawnBlack) {
        for (let y = y0; y < y1; y++) out.copyWithin(y * width, drawnY * width, (drawnY + 1) * width)
        continue
      }
      drawnStart = start
      drawnBlack = black
      drawnY = y0
      const inside = start + columns[0] >= 0 && start + columns[width - 1] < count
      for (let x = 0; x < width; x++) {
        let n = start + columns[x]
        if (!inside) n = ((n % count) + count) % count
        const y = (signal[n] - black) * brightness
        let red = y
        let green = y
        let blue = y
        if (color) {
          const u = chromaU[n] * chromaScale
          const v = chromaV[n] * chromaScale
          red += rV * v
          green += gU * u + gV * v
          blue += bU * u
        }
        const r = red <= 0 ? 0 : red >= 255 ? 255 : (red + 0.5) | 0
        const g = green <= 0 ? 0 : green >= 255 ? 255 : (green + 0.5) | 0
        const b = blue <= 0 ? 0 : blue >= 255 ? 255 : (blue + 0.5) | 0
        out[rowStart + x] = 0xff000000 | (b << 16) | (g << 8) | r
      }
      for (let y = y0 + 1; y < y1; y++) out.copyWithin(y * width, y0 * width, (y0 + 1) * width)
    }
    ctx.putImageData(image, 0, 0)
    return tv ? { vertical: decoded.vertical, notes: decoded.notes } : null
  }

  return { drawFrame }
}
