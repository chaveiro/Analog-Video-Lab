import type { OutputChain } from '../../board/outputTimeline'
import { clamp } from '../../../core/math'
import type { ColorMode, DisplayMode, FrameContext, ReceiverLock } from '../videoDriver'
import { createChainSpans, emptySpans, type ChainSpans } from './chainSpans'
import type { CompositeTiming } from './compositeTiming'
import type { FieldLock, FrameLock, FrameSpan, RowLines } from './frameLock'
import { ACC_RANGE, MEASURE_EVERY_LINES, MIN_BURST, MIN_BURST_LINES, burstWindow, medianOf } from './receiverCommon'
import { createSpanWindow, type SpanIntegrals, type WindowValue } from './spanWindow'
import { median, type SyncPulse, type SyncSeparator } from './syncSeparator'

/**
 * Digital model receiver for chains whose signal a board generates (a board driver with `generator`: the Phasor,
 * the AVR NTSC, the AVR TV Game, ...): the TV picture worked out from the boards' output timelines, with no sampling
 * and no filters but the one a TV cannot do without (the screen's Model setting; the sampled composite receiver is
 * its exact setting).
 *
 * 1. The chain's signal as spans of constant value (`chainSpans.ts`): each with its mean level and its own subcarrier
 *    component, from its generator stage through the board stages after it.
 * 2. Sync separation on the span levels, sliced half the standard's sync depth above the sync tip as the sampled
 *    receiver does, with a sync separator's integration: a dip below the slice shorter than `MIN_PULSE_US` is no
 *    pulse, a rise above it shorter than `MAX_GAP_US` does not end one (a colour carrier on the sync). The shared frame
 *    lock (`frameLock.ts`) finds the fields, the vertical hold and the line each screen row shows.
 * 3. Per line, over the burst gate (7 subcarrier periods centred on the standard's burst, `spanWindow.ts`): the
 *    back-porch clamp and the burst. The frame's mean burst is the reference (−U axis); with an alternating V (PAL)
 *    each line's burst says its V switch; ACC scales chroma to the nominal burst; the colour killer as the sampled one.
 * 4. A frame with colour: each pixel is the one-period window round it (`spanWindow.ts`): luma its mean, U / V its
 *    subcarrier component against the reference; with an alternating V the delay line averages each line's U / V
 *    with the line before's. A frame without (no burst): each pixel is its span's level, as sharp as the board's
 *    switches.
 *
 * Emulator-only: an ideal digital decoder: no cross-colour, dot crawl or filter ringing.
 */

/** Sync separator integration (µs): shorter dips below the slice are no pulses; shorter rises do not end one. */
const MIN_PULSE_US = 1
const MAX_GAP_US = 0.5
/** Spans shorter than this (µs) do not set the sync tip (a glitch below it would lower the slice). */
const MIN_TIP_US = 0.5
/** Burst gate: this many subcarrier periods centred on the standard's burst (the sampled receiver's 28 samples). */
const GATE_PERIODS = 7
/** The delay line averages a line with the one before it when that one started a line earlier, within this many
 *  samples. */
const DELAY_MATCH_SAMPLES = 2
/** Rows of windows kept for the delay line, and how close (source cycles) a row's start is to be the same row. */
const WINDOW_ROWS = 4
const SAME_START_CYCLES = 1e-6

/** One row's windows (`start`: the middle of the first one, source cycles). */
type WindowRow = { start: number; level: Float32Array; re: Float32Array; im: Float32Array }

type Decoded = {
  chain: OutputChain
  spans: ChainSpans
  integrals: SpanIntegrals | undefined
  /** Frame span for the lock (positions in nominal 4 fsc samples from the first span). */
  frame: FrameSpan
  /** Line syncs: leading edges (positions) and trailing edges (source cycles). */
  lineStarts: Float64Array
  lineEnds: Float64Array
  lineCount: number
  /** Per line: back-porch clamp level, V switch (±1). */
  clamps: Float32Array
  signs: Int8Array
  clampLevel: number
  lock: FieldLock
  /** Chroma demodulation: reference (unit vector along the mean burst) and gain; null: no colour (killed). */
  reference: { re: number; im: number; gain: number } | null
  notes: string[]
}

export function createModelReceiver(timing: CompositeTiming, separator: SyncSeparator, frameLock: FrameLock) {
  const { standard, lineCycles, frameCycles, ticksPerUs: cyclesPerUs, hSyncUs, active, samplesPerLine } = timing
  const { syncSlice } = timing.levels
  const { levels } = standard
  const { alternatingV } = standard.colour
  const { rV, gU, gV, bU } = standard.colour.matrix
  /** Position unit: one sample of the nominal 4 fsc grid (as the sampled receiver's), so the lock's capture ranges and
   *  field spacings are the same. */
  const period = lineCycles / samplesPerLine
  const frameSamples = frameCycles / period
  const spanBuilder = createChainSpans(frameCycles, 4 * period, levels)
  const spanWindow = createSpanWindow(frameCycles)
  const burst = burstWindow(timing)
  const cache = new Map<string, Decoded>()

  /** Line syncs and every sync pulse, from the span levels. */
  function separateSyncs(decoded: Decoded): SyncPulse[] {
    const { spans } = decoded
    const { count, starts, levels: spanLevels } = spans
    const end = (index: number) => (index + 1 < count ? starts[index + 1] : spans.end)
    let tip = Infinity
    for (let index = 0; index < count; index++) {
      if (end(index) - starts[index] >= MIN_TIP_US * cyclesPerUs) tip = Math.min(tip, spanLevels[index])
    }
    if (tip === Infinity) for (let index = 0; index < count; index++) tip = Math.min(tip, spanLevels[index])
    const slice = Math.max(syncSlice, tip + (syncSlice - levels.syncTip))
    // Runs below the slice, joined across short rises, then the long enough ones.
    const runs: { from: number; to: number }[] = []
    for (let index = 0; index < count; index++) {
      if (spanLevels[index] >= slice) continue
      const from = starts[index]
      const to = end(index)
      const last = runs[runs.length - 1]
      if (last && from - last.to < MAX_GAP_US * cyclesPerUs) last.to = to
      else runs.push({ from, to })
    }
    const pulses: SyncPulse[] = []
    const lineStarts: number[] = []
    const lineEnds: number[] = []
    for (const { from, to } of runs) {
      const width = (to - from) / cyclesPerUs
      if (width < MIN_PULSE_US) continue
      const pulse = { at: (from - spans.first) / period, width }
      pulses.push(pulse)
      if (separator.classify(width) === 'h') {
        lineStarts.push(pulse.at)
        lineEnds.push(to)
      }
    }
    decoded.lineStarts = Float64Array.from(lineStarts)
    decoded.lineEnds = Float64Array.from(lineEnds)
    decoded.lineCount = lineStarts.length
    return pulses
  }

  /** Per line: clamp and burst over the gate; the frame's reference, ACC and colour killer; the burst length for the
   *  compliance check. */
  function readBursts(decoded: Decoded): Record<string, number> {
    const { lineEnds, lineCount } = decoded
    const integrals = decoded.integrals as SpanIntegrals
    decoded.clamps = new Float32Array(lineCount)
    decoded.signs = new Int8Array(lineCount).fill(1)
    const burstRe = new Float64Array(lineCount)
    const burstIm = new Float64Array(lineCount)
    const value: WindowValue = { level: 0, re: 0, im: 0 }
    const halfGate = (GATE_PERIODS / 2) * decoded.spans.subcarrier
    const periodLevels = new Float64Array(GATE_PERIODS)
    let refRe = 0
    let refIm = 0
    let amplitude = 0
    let burstLines = 0
    const lengths: number[] = []
    for (let line = 0; line < lineCount; line++) {
      const gate = lineEnds[line] + burst.middleUs * cyclesPerUs
      // Clamp: the median of the gate's one-period means (as the sampled receiver: a burst ending inside the gate
      // leaves part of a cycle there).
      for (let period = 0; period < GATE_PERIODS; period++) {
        const from = gate - halfGate + period * decoded.spans.subcarrier
        spanWindow.windowValue(integrals, from, from + decoded.spans.subcarrier, value)
        periodLevels[period] = value.level
      }
      decoded.clamps[line] = medianOf(periodLevels, GATE_PERIODS)
      spanWindow.windowValue(integrals, gate - halfGate, gate + halfGate, value)
      burstRe[line] = value.re
      burstIm[line] = value.im
      const size = Math.hypot(value.re, value.im)
      if (size <= MIN_BURST) continue
      refRe += value.re
      refIm += value.im
      amplitude += size
      burstLines++
      if (line % MEASURE_EVERY_LINES === 0) lengths.push(burstLength(integrals, lineEnds[line], size / 2))
    }
    const clamps = Array.from(decoded.clamps).sort((a, b) => a - b)
    decoded.clampLevel = clamps.length ? clamps[clamps.length >> 1] : levels.blanking
    const refSize = Math.hypot(refRe, refIm)
    decoded.reference = null
    if (burstLines >= MIN_BURST_LINES && refSize > 0) {
      const acc = clamp(levels.burstAmplitude / (amplitude / burstLines), ACC_RANGE[0], ACC_RANGE[1])
      decoded.reference = { re: refRe / refSize, im: refIm / refSize, gain: acc / (levels.peakWhite - levels.black) }
      // V switch from the line's own burst: V after the reference's rotation (the burst at ±135°: +V on one line, −V on
      // the next).
      if (alternatingV) {
        const { re, im } = decoded.reference
        for (let line = 0; line < lineCount; line++) decoded.signs[line] = burstIm[line] * re - burstRe[line] * im <= 0 ? 1 : -1
      }
    }
    return lengths.length ? { 'color-burst': median(lengths) } : {}
  }

  /** Burst length (µs) after a line sync ending at `syncEnd`: one-period windows over the search window whose
   *  subcarrier is above `threshold` (half the line's burst). */
  function burstLength(integrals: SpanIntegrals, syncEnd: number, threshold: number): number {
    const value: WindowValue = { level: 0, re: 0, im: 0 }
    const { subcarrier } = integrals.spans
    const step = subcarrier / 4
    let count = 0
    for (let t = syncEnd; t < syncEnd + burst.searchUs * cyclesPerUs; t += step) {
      spanWindow.windowValue(integrals, t, t + subcarrier, value)
      if (Math.hypot(value.re, value.im) > threshold) count++
    }
    return count ? ((count + 3) * step) / cyclesPerUs : 0
  }

  /** The chain's frame decoded (cached per screen until its timelines change). */
  function decode(key: string, chain: OutputChain, generator: number): Decoded {
    const cached = cache.get(key)
    if (cached && cached.chain.length === chain.length && cached.chain.every((timeline, index) => timeline === chain[index])) return cached
    const decoded: Decoded = cached ?? {
      chain, spans: emptySpans(), integrals: undefined, frame: { count: frameSamples, period, seam: -1, repeating: false },
      lineStarts: new Float64Array(0), lineEnds: new Float64Array(0), lineCount: 0,
      clamps: new Float32Array(0), signs: new Int8Array(0), clampLevel: levels.blanking,
      lock: { fields: [], spacings: [], vertical: false, even: undefined, odd: undefined, cut: () => false },
      reference: null, notes: [],
    }
    decoded.chain = chain
    cache.set(key, decoded)
    spanBuilder.build(chain, generator, decoded.spans)
    decoded.integrals = spanWindow.integrate(decoded.spans, decoded.integrals)
    // A snapshot's seam is at the spans' start (position 0); a timeline without one starts at frame time 0.
    decoded.frame = { count: frameSamples, period, seam: chain[generator].seam === undefined ? -1 : 0, repeating: false }
    const pulses = separateSyncs(decoded)
    decoded.lock = frameLock.holdFields(decoded.frame, frameLock.fieldsOf(decoded.frame, pulses))
    const zones = readBursts(decoded)
    decoded.notes = separator.compliance(pulses, decoded.lock.fields, decoded.lock.spacings, zones, period / cyclesPerUs)
    return decoded
  }

  /**
   * Draw a chain from its generator stage `generator`, as the sampled receiver lays it out: TV view, the fields from
   * their field syncs and the lines from their line syncs (H flywheel where one is missing), the active part of the
   * line; raw view, every line of the frame. Returns the vertical lock of the TV view.
   */
  function drawFrame(ctx: FrameContext, chain: OutputChain, generator: number, displayMode: DisplayMode, colorMode: ColorMode,
    key: string, rows: RowLines): ReceiverLock | null {
    const decoded = decode(key, chain, generator)
    const { spans, reference, lock } = decoded
    const integrals = decoded.integrals as SpanIntegrals
    const { width, height } = ctx.canvas
    const image = ctx.createImageData(width, height)
    const out = new Int32Array(image.data.buffer, image.data.byteOffset, width * height)
    const tv = displayMode === 'tv'
    // A frame with colour is seen through one-period windows (its carrier is no picture detail), except the raw
    // black and white view, which plots the signal itself; one without, span by span.
    const windowed = reference !== null && (tv || colorMode === 'color')
    const color = colorMode === 'color' && reference !== null
    // Columns: source cycles from 0H (TV view: the active part of the line) or from the line start (raw view).
    const uStart = tv ? active.start : 0
    const uSpan = tv ? active.end - active.start : 1
    const lineUs = lineCycles / cyclesPerUs
    const column = (x: number) => {
      const us = (uStart + ((x + 0.5) / width) * uSpan) * lineUs
      return (tv ? us - hSyncUs : us) * cyclesPerUs
    }
    const columnStep = (uSpan * lineCycles) / width
    const fullScale = levels.peakWhite - levels.syncTip
    const brightness = tv ? 255 / (levels.peakWhite - levels.black) : 255 / fullScale
    const chromaScale = tv ? 255 : (255 * (levels.peakWhite - levels.black)) / fullScale
    /** Picture black above the clamped back porch: the standard's set-up (NTSC 7.5 IRE; PAL none). */
    const setup = levels.black - levels.blanking
    const { first, end, subcarrier } = spans
    // Windows of the last rows worked out: a line's are the next line's delay line (interlaced: two rows on).
    const windowRows = Array.from({ length: WINDOW_ROWS }, (): WindowRow => ({
      start: NaN, level: new Float32Array(width), re: new Float32Array(width), im: new Float32Array(width),
    }))
    let nextWindowRow = 0
    const windowsFrom = (start: number) => {
      const found = windowRows.find((row) => Math.abs(row.start - start) < SAME_START_CYCLES)
      if (found) return found
      const row = windowRows[nextWindowRow]
      nextWindowRow = (nextWindowRow + 1) % WINDOW_ROWS
      row.start = start
      spanWindow.rowWindows(integrals, start, columnStep, width, subcarrier / 2, row.level, row.re, row.im)
      return row
    }
    /** Line sync at or before position `at` (-1: none). */
    const lineBefore = (at: number) => {
      let low = 0
      let high = decoded.lineCount
      while (low < high) {
        const middle = (low + high) >> 1
        if (decoded.lineStarts[middle] <= at) low = middle + 1
        else high = middle
      }
      return low - 1
    }
    /** Packed RGBA of luma level `level` and subcarrier component (re, im) (V times `sign`) on a line clamped at
     *  `black`; with the line before's component (prevRe, prevIm, its own V switch) averaged in (delay line). */
    const pixel = (level: number, re: number, im: number, black: number, sign: number, delayed: boolean, pRe: number, pIm: number, pSign: number) => {
      const y = (level - black) * brightness
      let red = y
      let green = y
      let blue = y
      if (color && reference) {
        // U + jV = −(component · conj(reference)) · gain (V times the line's switch).
        let u = -(re * reference.re + im * reference.im)
        let v = -(im * reference.re - re * reference.im) * sign
        if (delayed) {
          u = (u - (pRe * reference.re + pIm * reference.im)) / 2
          v = (v - (pIm * reference.re - pRe * reference.im) * pSign) / 2
        }
        u *= reference.gain * chromaScale
        v *= reference.gain * chromaScale
        red += rV * v
        green += gU * u + gV * v
        blue += bU * u
      }
      const r = red <= 0 ? 0 : red >= 255 ? 255 : (red + 0.5) | 0
      const g = green <= 0 ? 0 : green >= 255 ? 255 : (green + 0.5) | 0
      const b = blue <= 0 ? 0 : blue >= 255 ? 255 : (blue + 0.5) | 0
      return 0xff000000 | (b << 16) | (g << 8) | r
    }
    let drawnStart = NaN
    let drawnBlack = NaN
    let drawnY = -1

    frameLock.forEachRow({ ...decoded.frame, first, lineStarts: decoded.lineStarts, lineCount: decoded.lineCount, even: lock.even, odd: lock.odd },
      rows, tv, height, (y0, y1, base, line) => {
        const black = !tv ? levels.syncTip : line >= 0 ? decoded.clamps[line] + setup : decoded.clampLevel + setup
        // Line-doubled (progressive) fields: both rows show the same line.
        if (base === drawnStart && black === drawnBlack) {
          for (let y = y0; y < y1; y++) out.copyWithin(y * width, drawnY * width, (drawnY + 1) * width)
          return
        }
        drawnStart = base
        drawnBlack = black
        drawnY = y0
        const rowOffset = y0 * width
        const rowStart = first + base * period
        if (windowed) drawWindowed(rowOffset, rowStart, line, black)
        else drawSpans(rowOffset, rowStart, black)
        for (let y = y0 + 1; y < y1; y++) out.copyWithin(y * width, y0 * width, (y0 + 1) * width)
      })

    /** A row through one-period windows: luma and chroma, each pixel demodulated as part of its line (TV view: the
     *  row's; raw view: the line its time falls in, a row crossing a line sync), with the delay line. */
    function drawWindowed(rowOffset: number, rowStart: number, line: number, black: number) {
      const start = rowStart + column(0)
      const current = windowsFrom(start)
      const startPosition = (start - first) / period
      const stepPosition = columnStep / period
      let at = line >= 0 ? line : lineBefore(startPosition)
      for (let x = 0; x < width; at++) {
        const next = line >= 0 || at + 1 >= decoded.lineCount ? Infinity : decoded.lineStarts[at + 1]
        const to = Math.min(width, Math.max(x, Math.ceil((next - startPosition) / stepPosition)))
        drawLinePart(rowOffset, current, start, x, to, at, black)
        x = to
      }
    }

    /** Pixels `from`..`to` of a windowed row as part of line `at` (-1: none before them). */
    function drawLinePart(rowOffset: number, current: WindowRow, start: number, from: number, to: number, at: number, black: number) {
      const sign = at >= 0 ? decoded.signs[at] : 1
      // Delay line: the line before, when it started one line earlier.
      const previous = at - 1
      const delayed = color && alternatingV && previous >= 0
        && Math.abs(decoded.lineStarts[at] - decoded.lineStarts[previous] - samplesPerLine) <= DELAY_MATCH_SAMPLES
      const prevSign = delayed ? decoded.signs[previous] : 1
      const before = delayed ? windowsFrom(start - (decoded.lineStarts[at] - decoded.lineStarts[previous]) * period) : current
      const { level, re, im } = current
      // Runs of equal windows (a span longer than a period, the same colour on both lines) share their pixel.
      let lastLevel = NaN
      let lastRe = NaN
      let lastIm = NaN
      let lastPrevRe = NaN
      let lastPrevIm = NaN
      let value = 0
      for (let x = from; x < to; x++) {
        if (level[x] !== lastLevel || re[x] !== lastRe || im[x] !== lastIm || before.re[x] !== lastPrevRe || before.im[x] !== lastPrevIm) {
          lastLevel = level[x]
          lastRe = re[x]
          lastIm = im[x]
          lastPrevRe = before.re[x]
          lastPrevIm = before.im[x]
          value = pixel(lastLevel, lastRe, lastIm, black, sign, delayed, lastPrevRe, lastPrevIm, prevSign)
        }
        out[rowOffset + x] = value
      }
    }

    /** A row span by span (no colour): each pixel its span's level. */
    function drawSpans(rowOffset: number, rowStart: number, black: number) {
      let span = -1
      let spanFrom = Infinity
      let spanEnd = -Infinity
      let value = 0
      for (let x = 0; x < width; x++) {
        let time = rowStart + column(x)
        // The frame is circular: past its end it goes on at its start (and before its start, at its end).
        if (time >= end) time -= frameCycles
        else if (time < first) time += frameCycles
        if (time < spanFrom || time >= spanEnd) {
          // Along the row the spans follow one another: step to the next ones, search only after a jump.
          if (span >= 0 && time >= spanEnd && span + 1 < spans.count && spans.starts[span + 1] <= time) {
            do span++
            while (span + 1 < spans.count && spans.starts[span + 1] <= time)
          } else span = spanWindow.spanAt(spans, time)
          spanFrom = spans.starts[span]
          spanEnd = span + 1 < spans.count ? spans.starts[span + 1] : end
          value = pixel(spans.levels[span], 0, 0, black, 1, false, 0, 0, 1)
        }
        out[rowOffset + x] = value
      }
    }

    ctx.putImageData(image, 0, 0)
    return tv ? { vertical: lock.vertical, notes: decoded.notes } : null
  }

  return { drawFrame }
}
