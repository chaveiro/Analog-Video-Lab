import { MUX, clamp, type ColorMode, type DisplayMode, type FrameContext, type MuxTimeline, type ReceiverLock, type SignalChain } from './videoDriver'

/**
 * Composite PAL receiver for boards that generate their whole signal (board drivers with `generator`, e.g. the
 * Phasor DACs): the TV screen is decoded from the voltage alone, as a colour TV does, instead of from the source
 * raster through mux stages.
 *
 * 1. The composite is sampled at 4 × the colour subcarrier (17.73 MHz, 1135 samples a line) on the board's own
 *    clock when it runs at that rate (sampling in the middle of its cycles), a whole frame (the snapshot is a
 *    circular buffer of the last 40 ms).
 * 2. Sync separation at the slice level: line syncs (3.5–6.5 µs), broad pulses (> 20 µs) whose groups start the
 *    fields. A field sync half a line off the line syncs is a second (interlaced) field; a signal whose fields
 *    all start on a line (progressive, e.g. 313-line fields) shows each field on both rows (line doubling).
 * 3. Per line: back-porch clamp (mean over the burst window), the burst vector (demodulated on the 4-sample grid).
 *    The mean burst of the frame is the subcarrier reference (−U axis); each line's burst says the sign of its
 *    V switch; ACC scales chroma so the burst has its nominal amplitude, AGC scales luma so the sync is 0.3 V deep.
 * 4. Luma: [1/2 1 1 1 1/2] / 4 notch (zeros at fsc and 2·fsc). Chroma = composite − luma, demodulated with the
 *    reference (U, ±V), averaged over one subcarrier period, then the PAL delay line averages each line with the
 *    one before it (what makes Phasor's alternate-line colour trick work).
 *
 * Emulator-only: a model of an ideal PAL decoder, not of a particular TV.
 */

export type ReceiverConfig = {
  lines: number
  lineCycles: number
  frameCycles: number
  cyclesPerUs: number
  /** 0H position in the line, µs (front porch). */
  hSyncUs: number
  /** Picture part of the line (line fractions) and of each field (first / last picture line, 1-based). */
  activeStart: number
  activeEnd: number
  pictureFirstLine: number
  pictureLastLine: number
  syncTip: number
  black: number
  peakWhite: number
  burstAmplitude: number
  syncSlice: number
  /** Subcarrier periods per line (PAL: 283.75): 4 samples each. */
  subcarrierPerLine: number
}

/** Raw view: the line drawn on each screen row; TV view without vertical lock: the line each row shows. */
export type RowLines = { raw: readonly number[]; unlockedTv: (row: number) => number }

const S = [0, 1, 0, -1]
const C = [1, 0, -1, 0]
/** Luma notch taps over n-2..n+2. */
const LUMA_EDGE = 0.125
const LUMA_MIDDLE = 0.25
const H_PULSE_US = [3.5, 6.5] as const
const BROAD_PULSE_MIN_US = 20
/** Burst / clamp window: from 0H + 4.7 µs, 64 samples (3.6 µs, 16 subcarrier periods). */
const BURST_FROM_US = 4.7
const BURST_SAMPLES = 64
/** Sync tip measured from 0H + 1 µs over 2 µs. */
const TIP_FROM_US = 1
const TIP_US = 2
/** Colour killer: weaker bursts (volts) or fewer lines with burst. */
const MIN_BURST = 0.02
const MIN_BURST_LINES = 50
const ACC_RANGE = [0.25, 4] as const
const AGC_RANGE = [0.5, 2] as const
/** A field sync group: broad pulses less than this many lines apart. */
const FIELD_GROUP_LINES = 1.5
/** A field sync group starting this soon after the frame's seam may be the tail of one cut by it. */
const SEAM_GROUP_LINES = 4
/** Line syncs within this of where the receiver expects one are followed (µs). */
const H_CAPTURE_US = 8
/** Field syncs this many lines apart (± tolerance) keep vertical hold. */
const FIELD_LINES = [310, 315] as const
/** PAL: R-Y, B-Y from V, U (luminance units). */
const R_V = 1.14
const G_U = -0.395
const G_V = -0.581
const B_U = 2.032

type Field = { start: number; second: boolean }

type Decoded = {
  timelines: readonly MuxTimeline[]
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
  /** H-sync lines: 0H (sample position), clamp level, in time order. */
  lineStarts: Float64Array
  lineClamps: Float32Array
  lineCount: number
  clampLevel: number
  agc: number
  fields: Field[]
  /** Fields the TV view shows on even / odd rows (undefined without vertical hold). */
  even: Field | undefined
  odd: Field | undefined
  /** Luma and chroma decoded over the whole frame (raw view, rolling picture), or only the shown fields' lines. */
  full: boolean
  /** Sample position of the frame's seam (-1: unknown). */
  seam: number
  vertical: boolean
}

export function createPalReceiver(config: ReceiverConfig) {
  const { lineCycles, frameCycles, cyclesPerUs } = config
  const samplesPerLine = Math.round(config.subcarrierPerLine * 4)
  const nominalPeriod = lineCycles / samplesPerLine
  const cache = new Map<string, Decoded>()

  /**
   * Composite of the chain from its last generator stage on, sampled into `decoded.voltage` in time order: the
   * snapshot is a circular buffer whose seam is where it ends, so sample 0 is the oldest data (just after the seam,
   * one frame earlier) and the last sample the newest (just before it). One sample per board clock cycle, with no
   * break in time: the subcarrier phase of the 4-sample grid holds over the whole frame (cut at the frame's start
   * instead, the part before and the part after the cut lie on grids up to 270° apart, and the burst reference of the
   * frame mixes them).
   */
  function sample(chain: SignalChain, generator: number, decoded: Decoded) {
    const source = chain[generator]
    const clock = source.clock
    const period = clock && Math.abs(clock.period / nominalPeriod - 1) < 1e-3 ? clock.period : nominalPeriod
    const grid = (clock ? clock.origin : 0) + period / 2
    const seam = source.seam
    // Time of sample 0 (frame cycles; negative: the previous frame, before the seam) and the end of the samples.
    const first = seam === undefined
      ? (((grid % period) + period) % period)
      : grid + Math.ceil((seam - frameCycles - grid) / period) * period
    const end = seam === undefined ? frameCycles : seam
    const count = Math.max(0, Math.ceil((end - first) / period))
    if (decoded.voltage.length < count) {
      decoded.voltage = new Float32Array(count)
      decoded.luma = new Float32Array(count)
      decoded.chromaU = new Float32Array(count)
      decoded.chromaV = new Float32Array(count)
    }
    decoded.count = count
    decoded.period = period
    decoded.first = first
    const { voltage } = decoded
    /** Frame time (0..frameCycles) of sample n. */
    const frameTime = (n: number) => {
      const time = first + n * period
      return time < 0 ? time + frameCycles : time
    }
    // The generator stage, switch by switch over each run of increasing frame time (before the seam's wrap, after
    // it): a DC level fills its samples, a level pair alternates on its period.
    const { at, codes, levels, pair } = source
    const switches = at.length
    /** Samples n0..n1 at frame times frameTime(n0) + (n − n0) · period. */
    const fill = (n0: number, n1: number) => {
      if (switches === 0) {
        voltage.fill(config.black, n0, n1)
        return
      }
      const t0 = frameTime(n0)
      // Switch active at t0 (-1: before the first switch, the output holds the frame's last one).
      let low = 0
      let high = switches
      while (low < high) {
        const middle = (low + high) >> 1
        if (at[middle] <= t0) low = middle + 1
        else high = middle
      }
      let index = low - 1
      let n = n0
      while (n < n1) {
        const next = index + 1 < switches ? n0 + Math.ceil((at[index + 1] - t0) / period) : n1
        const stop = Math.min(n1, Math.max(n, next))
        const current = index < 0 ? switches - 1 : index
        const code = codes[current]
        if (code === MUX.levelPair && pair) {
          const cycle = pair.periods[current]
          const origin = pair.origins[current]
          const duty = pair.duties[current]
          const high = levels[current]
          const low = pair.levels[current]
          for (; n < stop; n++) {
            const phase = (t0 + (n - n0) * period - origin) / cycle
            voltage[n] = phase - Math.floor(phase) < duty ? high : low
          }
        } else {
          voltage.fill(code === MUX.levelDac ? levels[current] : code === MUX.sync ? config.syncTip : config.black, n, stop)
          n = stop
        }
        index++
      }
    }
    const wrap = first < 0 ? Math.min(count, Math.ceil(-first / period)) : 0
    if (wrap > 0) fill(0, wrap)
    fill(wrap, count)
    // Boards downstream of the generator: their mux stages on the composite.
    const stages = chain.slice(generator + 1)
    if (stages.length === 0) return
    const cursors = new Int32Array(stages.length).fill(-1)
    let previous = -Infinity
    for (let sample = 0; sample < count; sample++) {
      const time = frameTime(sample)
      // Past the seam's wrap the frame time starts again.
      if (time < previous) cursors.fill(-1)
      previous = time
      let value = voltage[sample]
      for (let stage = 0; stage < stages.length; stage++) {
        const timeline = stages[stage]
        const { at, codes } = timeline
        if (at.length === 0) continue
        let index = cursors[stage]
        while (index + 1 < at.length && at[index + 1] <= time) index++
        cursors[stage] = index
        const current = index < 0 ? at.length - 1 : index
        const code = codes[current]
        if (code === MUX.levelPair && timeline.pair) {
          const { periods, origins, duties, levels } = timeline.pair
          const phase = (time - origins[current]) / periods[current]
          value = phase - Math.floor(phase) < duties[current] ? timeline.levels[current] : levels[current]
        } else if (code === MUX.levelDac) value = timeline.levels[current]
        else if (code === MUX.sync) value = config.syncTip
        else if (code === MUX.black) value = config.black
        else if (code === MUX.invertedVideo || code === MUX.invertedBurst) value = config.black + config.peakWhite - value
      }
      voltage[sample] = value
    }
  }

  /**
   * Decode the chain's frame. Sync, fields, clamp and burst are worked out over the whole frame; luma and chroma
   * (most of the work) only over the picture lines of the fields the TV view shows unless `full` (the raw view and a
   * picture without vertical hold use every line): half the frame for progressive fields, shown on both rows.
   */
  function decode(key: string, chain: SignalChain, generator: number, full: boolean): Decoded {
    const cached = cache.get(key)
    if (cached && (cached.full || !full) && cached.timelines.length === chain.length
      && cached.timelines.every((timeline, index) => timeline === chain[index])) return cached
    const decoded: Decoded = cached ?? {
      timelines: chain, count: 0, period: nominalPeriod, first: 0,
      voltage: new Float32Array(0), luma: new Float32Array(0), chromaU: new Float32Array(0), chromaV: new Float32Array(0),
      signed: new Float32Array(0),
      lineStarts: new Float64Array(0), lineClamps: new Float32Array(0), lineCount: 0, clampLevel: config.black, agc: 1,
      fields: [], even: undefined, odd: undefined, full: false, seam: -1, vertical: false,
    }
    decoded.timelines = chain
    cache.set(key, decoded)
    sample(chain, generator, decoded)
    const { count, period, voltage, luma, chromaU, chromaV } = decoded
    const usToSamples = (us: number) => (us * cyclesPerUs) / period

    // Sync separation.
    const starts: number[] = []
    const broads: number[] = []
    const hMin = usToSamples(H_PULSE_US[0])
    const hMax = usToSamples(H_PULSE_US[1])
    const broadMin = usToSamples(BROAD_PULSE_MIN_US)
    let lowFrom = -1
    for (let n = 1; n < count; n++) {
      const low = voltage[n] < config.syncSlice
      if (low && voltage[n - 1] >= config.syncSlice) lowFrom = n
      else if (!low && lowFrom >= 0 && voltage[n - 1] < config.syncSlice) {
        const width = n - lowFrom
        if (width >= hMin && width <= hMax) starts.push(lowFrom)
        else if (width >= broadMin) broads.push(lowFrom)
        lowFrom = -1
      }
    }
    const lineCount = starts.length
    if (decoded.lineStarts.length < lineCount) {
      decoded.lineStarts = new Float64Array(lineCount)
      decoded.lineClamps = new Float32Array(lineCount)
    }
    const { lineStarts, lineClamps } = decoded
    for (let index = 0; index < lineCount; index++) lineStarts[index] = starts[index]
    decoded.lineCount = lineCount

    // Fields: the first broad pulse of each group; second fields start half a line off the line syncs. The samples
    // run from the oldest to the newest data, the seam at both ends: a group at the very start may be the tail of a
    // group that started before, so it does not start a field.
    decoded.seam = chain[generator].seam === undefined ? -1 : 0
    const afterSeam = (position: number) => decoded.seam >= 0 ? (((position - decoded.seam) % count) + count) % count : Infinity
    decoded.fields = []
    for (let index = 0; index < broads.length; index++) {
      const start = broads[index]
      if (index > 0 && start - broads[index - 1] < FIELD_GROUP_LINES * samplesPerLine) continue
      if (afterSeam(start) < SEAM_GROUP_LINES * samplesPerLine) continue
      let line = -1
      for (let other = lineCount - 1; other >= 0; other--) if (lineStarts[other] < start) { line = other; break }
      const offset = line >= 0 ? ((start - lineStarts[line]) / samplesPerLine) % 1 : 0
      decoded.fields.push({ start, second: offset > 0.25 && offset < 0.75 })
    }
    // Vertical hold: field syncs at field spacing (two fields on either side of the seam are not compared).
    const fields = decoded.fields
    decoded.vertical = fields.length > 0 && fields.every((field, index) => {
      if (index === 0) return true
      const previous = fields[index - 1].start
      if (afterSeam(field.start) < field.start - previous) return true
      const lines = (field.start - previous) / samplesPerLine
      return lines >= FIELD_LINES[0] && lines <= FIELD_LINES[1]
    })

    // Fields shown: the frame is a circular buffer, so a field whose picture runs past its end (the seam) mixes two
    // moments (and breaks the delay line there): fields clear of it come first. Interlaced: the first and the second
    // field; progressive (fields of one kind): the same field on both rows (line doubling).
    const linesToSamples = lineCycles / period
    const pictureSpan = config.pictureLastLine * linesToSamples
    const cut = (field: Field) => decoded.seam < 0 ? field.start + pictureSpan >= count : field.start + pictureSpan > count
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
      .map((field): [number, number] => [
        Math.max(0, Math.floor(field.start + (config.pictureFirstLine - 3 + (field.second ? 0.5 : 0)) * linesToSamples)),
        Math.min(count, Math.ceil(field.start + (config.pictureLastLine + 1) * linesToSamples)),
      ])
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
    const { signed } = decoded
    luma.set(voltage.subarray(0, Math.min(2, count)))
    for (const [from, to] of ranges) {
      signed.fill(0, from, to)
      for (let n = Math.max(2, from); n < Math.min(count - 2, to); n++) {
        const value = LUMA_EDGE * (voltage[n - 2] + voltage[n + 2]) + LUMA_MIDDLE * (voltage[n - 1] + voltage[n] + voltage[n + 1])
        luma[n] = value
        signed[n] = (n & 2 ? value - voltage[n] : voltage[n] - value)
      }
    }
    for (let n = Math.max(2, count - 2); n < count; n++) luma[n] = voltage[n]

    // Per line: clamp, sync depth, burst.
    const burstFrom = Math.round(usToSamples(BURST_FROM_US))
    const tipFrom = Math.round(usToSamples(TIP_FROM_US))
    const tipCount = Math.max(1, Math.round(usToSamples(TIP_US)))
    const burstQ = new Float64Array(lineCount)
    const burstI = new Float64Array(lineCount)
    const depths: number[] = []
    let refQ = 0
    let refI = 0
    let amplitude = 0
    let burstLines = 0
    for (let line = 0; line < lineCount; line++) {
      const zeroH = lineStarts[line]
      const from = zeroH + burstFrom
      if (from + BURST_SAMPLES > count) {
        lineClamps[line] = config.black
        continue
      }
      let sum = 0
      for (let n = from; n < from + BURST_SAMPLES; n++) sum += voltage[n]
      const level = sum / BURST_SAMPLES
      lineClamps[line] = level
      let q = 0
      let i = 0
      for (let n = from; n < from + BURST_SAMPLES; n++) {
        const chroma = voltage[n] - level
        q += chroma * S[n & 3]
        i += chroma * C[n & 3]
      }
      q *= 2 / BURST_SAMPLES
      i *= 2 / BURST_SAMPLES
      burstQ[line] = q
      burstI[line] = i
      const size = Math.hypot(q, i)
      if (size > MIN_BURST) {
        refQ += q
        refI += i
        amplitude += size
        burstLines++
      }
      let tip = 0
      for (let n = zeroH + tipFrom; n < zeroH + tipFrom + tipCount; n++) tip += voltage[n]
      depths.push(level - tip / tipCount)
    }
    depths.sort((a, b) => a - b)
    const depth = depths.length ? depths[depths.length >> 1] : config.black - config.syncTip
    decoded.agc = clamp((config.black - config.syncTip) / Math.max(1e-3, depth), AGC_RANGE[0], AGC_RANGE[1])
    const clamps = Array.from(lineClamps.subarray(0, lineCount)).sort((a, b) => a - b)
    decoded.clampLevel = clamps.length ? clamps[clamps.length >> 1] : config.black

    // Chroma: reference = −(mean burst), U / V per line, PAL delay line.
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
      const acc = clamp(config.burstAmplitude / (amplitude / burstLines), ACC_RANGE[0], ACC_RANGE[1])
      // Volts of U / V → luminance units (0.7 V of picture = 1).
      const gain = acc / (config.peakWhite - config.black)
      const before = Math.round(usToSamples(config.hSyncUs))
      let previousU = new Float32Array(samplesPerLine)
      let previousV = new Float32Array(samplesPerLine)
      let currentU = new Float32Array(samplesPerLine)
      let currentV = new Float32Array(samplesPerLine)
      let previousStart = -Infinity
      for (let line = 0; line < lineCount; line++) {
        const start = lineStarts[line] - before
        const end = Math.min(count - 2, start + samplesPerLine, line + 1 < lineCount ? lineStarts[line + 1] - before : Infinity)
        if (start < 2 || !inRanges(start)) continue
        // V switch from the line's own burst (+V: burst at +135°).
        const sign = burstQ[line] * rotI + burstI[line] * rotQ >= 0 ? 1 : -1
        const delayed = Math.abs(start - previousStart - samplesPerLine) <= 2
        for (let n = start; n < end; n++) {
          // One subcarrier period around n (n-1..n+2), demodulated on the sample grid: sin terms on odd samples.
          const odd = n & 1
          const q = 0.5 * (odd ? signed[n] + signed[n + 2] : signed[n - 1] + signed[n + 1])
          const i = 0.5 * (odd ? signed[n - 1] + signed[n + 1] : signed[n] + signed[n + 2])
          const u = (q * rotQ - i * rotI) * gain
          const v = (q * rotI + i * rotQ) * gain * sign
          const k = n - start
          currentU[k] = u
          currentV[k] = v
          chromaU[n] = delayed ? (u + previousU[k]) / 2 : u
          chromaV[n] = delayed ? (v + previousV[k]) / 2 : v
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
   * Draw a chain whose stage `generator` (the last generator stage) makes the composite. TV view: fields from their
   * field syncs, lines from their line syncs (H flywheel where one is missing), the active part of the line;
   * raw view: the frame as it is, every line. Returns the vertical lock of the TV view.
   */
  function drawFrame(
    ctx: FrameContext,
    chain: SignalChain,
    generator: number,
    displayMode: DisplayMode,
    colorMode: ColorMode,
    key: string,
    rows: RowLines,
  ): ReceiverLock | null {
    const decoded = decode(key, chain, generator, displayMode !== 'tv')
    const { width, height } = ctx.canvas
    const image = ctx.createImageData(width, height)
    const out = new Int32Array(image.data.buffer, image.data.byteOffset, width * height)
    const tv = displayMode === 'tv'
    const color = colorMode === 'color'
    const { count, period, first, voltage, luma, chromaU, chromaV, lineStarts, lineClamps } = decoded
    const samplesPerUs = cyclesPerUs / period
    /** Sample position of frame time `time` (cycles), whatever the frame's seam. */
    const positionOf = (time: number) => ((((time - first) % frameCycles) + frameCycles) % frameCycles) / period
    const pictureLines = config.pictureLastLine - config.pictureFirstLine + 1
    const rowCount = tv ? 2 * pictureLines : rows.raw.length
    const screenRow = (row: number) => Math.floor((row / rowCount) * height)
    const uStart = tv ? config.activeStart : 0
    const uSpan = tv ? config.activeEnd - config.activeStart : 1
    const fullScale = config.peakWhite - config.syncTip
    // Columns: samples from 0H (TV) or from the line start (raw).
    const columns = new Int32Array(width)
    for (let x = 0; x < width; x++) {
      const us = (uStart + ((x + 0.5) / width) * uSpan) * (lineCycles / cyclesPerUs)
      columns[x] = Math.round((tv ? us - config.hSyncUs : us) * samplesPerUs)
    }
    // Shown level (0..255) = (signal − offset) · scale: TV view from the line's clamp with AGC, raw view the volts;
    // chroma (luminance units) times `chromaScale`. B&W raw view plots the composite itself.
    const brightness = tv ? (255 * decoded.agc) / (config.peakWhite - config.black) : 255 / fullScale
    const chromaScale = tv ? 255 : (255 * (config.peakWhite - config.black)) / fullScale
    const signal = !tv && !color ? voltage : luma
    const evenField = decoded.even
    const oddField = decoded.odd
    const capture = H_CAPTURE_US * samplesPerUs
    // Without vertical hold the line oscillator still locks: any line sync within half a line.
    const freeCapture = (lineCycles / period) / 2

    for (let row = 0; row < rowCount; row++) {
      const y0 = screenRow(row)
      const y1 = Math.min(height, Math.max(y0 + 1, screenRow(row + 1)))
      if (row + 1 < rowCount && screenRow(row + 1) === y0 && Math.min(height, Math.max(y0 + 1, screenRow(row + 2))) >= y1) continue
      const rowStart = y0 * width
      // Line start (sample position of 0H, or of the line start in raw view) and its clamp level.
      let base: number
      let black = tv ? decoded.clampLevel : config.syncTip
      if (tv) {
        let predicted: number
        const field = row & 1 ? oddField : evenField
        if (field) {
          const line = config.pictureFirstLine + (row >> 1)
          predicted = field.start + (line - 1 + (field.second ? 0.5 : 0)) * (lineCycles / period)
        } else {
          predicted = positionOf((rows.unlockedTv(row) - 1) * lineCycles + config.hSyncUs * cyclesPerUs)
        }
        const nearest = nearestLine(decoded, predicted, field ? capture : freeCapture)
        base = nearest >= 0 ? lineStarts[nearest] : predicted
        if (nearest >= 0) black = lineClamps[nearest]
      } else {
        base = positionOf((rows.raw[row] - 1) * lineCycles)
      }
      const start = Math.round(base)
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
          red += R_V * v
          green += G_U * u + G_V * v
          blue += B_U * u
        }
        const r = red <= 0 ? 0 : red >= 255 ? 255 : (red + 0.5) | 0
        const g = green <= 0 ? 0 : green >= 255 ? 255 : (green + 0.5) | 0
        const b = blue <= 0 ? 0 : blue >= 255 ? 255 : (blue + 0.5) | 0
        out[rowStart + x] = 0xff000000 | (b << 16) | (g << 8) | r
      }
      for (let y = y0 + 1; y < y1; y++) out.copyWithin(y * width, y0 * width, (y0 + 1) * width)
    }
    ctx.putImageData(image, 0, 0)
    return tv ? { vertical: decoded.vertical } : null
  }

  return { drawFrame }
}

/** Index of the last stage of a chain that generates its own composite, or -1. */
export const lastGeneratorStage = (chain: SignalChain) => {
  for (let stage = chain.length - 1; stage >= 0; stage--) if (chain[stage].generator) return stage
  return -1
}
