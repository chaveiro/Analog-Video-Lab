import type { ChainSpans } from './chainSpans'

/**
 * A TV's one-period view of a chain's spans: over any window of time, the mean level (what the chroma trap leaves:
 * luma, back-porch clamp) and the subcarrier component (the chroma demodulated over the window: burst, colour), exact
 * for the piecewise constant spans. Boards that make their colour carrier by switching DC levels faster than the
 * subcarrier (the Phasor's DACs at 4 × fsc) and boards whose outputs carry it as a periodic wave (`levelPair`,
 * `levelWave`: the span's own component) read alike.
 *
 * Prefix integrals from the spans' start make every window O(1) once its spans are found: P = ∫ f, CQ = ∫ f·e^(−jωt)
 * of the spans' DC levels, CZ = ∫ Z (the spans' own subcarrier components). Over [a, b]: level = ΔP / (b − a),
 * component = (2·ΔCQ + ΔCZ) / (b − a) (signal = level + Re{component · e^(jωt)}).
 */
export type SpanIntegrals = {
  spans: ChainSpans
  /** Angular frequency of the spans' subcarrier (radians per source cycle). */
  omega: number
  /** Integrals up to each span's start (count + 1 entries: the last one at the spans' end). */
  p: Float64Array
  cqRe: Float64Array
  cqIm: Float64Array
  czRe: Float64Array
  czIm: Float64Array
  /** e^(−jω·start) of each span (count + 1). */
  eRe: Float64Array
  eIm: Float64Array
}

/** A window's value: mean level and subcarrier component. */
export type WindowValue = { level: number; re: number; im: number }

export function createSpanWindow(frameCycles: number) {
  /** The spans' prefix integrals (`into`: reused buffers, grown as needed). */
  function integrate(spans: ChainSpans, into?: SpanIntegrals): SpanIntegrals {
    const n = spans.count + 1
    const omega = (2 * Math.PI) / spans.subcarrier
    const ints: SpanIntegrals = into && into.p.length >= n ? { ...into, spans, omega } : {
      spans, omega, p: new Float64Array(n), cqRe: new Float64Array(n), cqIm: new Float64Array(n), czRe: new Float64Array(n),
      czIm: new Float64Array(n), eRe: new Float64Array(n), eIm: new Float64Array(n),
    }
    const { starts, levels, re, im, count } = spans
    let p = 0
    let cqRe = 0
    let cqIm = 0
    let czRe = 0
    let czIm = 0
    let eRe = Math.cos(omega * spans.first)
    let eIm = -Math.sin(omega * spans.first)
    for (let index = 0; index <= count; index++) {
      ints.p[index] = p
      ints.cqRe[index] = cqRe
      ints.cqIm[index] = cqIm
      ints.czRe[index] = czRe
      ints.czIm[index] = czIm
      ints.eRe[index] = eRe
      ints.eIm[index] = eIm
      if (index === count) break
      const end = index + 1 < count ? starts[index + 1] : spans.end
      const duration = end - starts[index]
      const level = levels[index]
      p += level * duration
      // level · (E(start) − E(end)) / (jω), E(t) = e^(−jωt); (x + jy) / j = y − jx
      const endRe = Math.cos(omega * end)
      const endIm = -Math.sin(omega * end)
      cqRe += (level * (eIm - endIm)) / omega
      cqIm -= (level * (eRe - endRe)) / omega
      czRe += re[index] * duration
      czIm += im[index] * duration
      eRe = endRe
      eIm = endIm
    }
    return ints
  }

  /** Index of the span holding time `time` (within the spans' first..end). */
  function spanAt(spans: ChainSpans, time: number): number {
    let low = 0
    let high = spans.count - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (spans.starts[middle] <= time) low = middle
      else high = middle - 1
    }
    return low
  }

  /** Integrals from the spans' start to time `time` (in span `index`), into out[0..4] (P, CQ re / im, CZ re / im);
   *  `eRe` / `eIm` = e^(−jω·time). */
  function integralTo(ints: SpanIntegrals, index: number, time: number, eRe: number, eIm: number, out: Float64Array) {
    const { spans, omega } = ints
    const dt = time - spans.starts[index]
    const level = spans.levels[index]
    out[0] = ints.p[index] + level * dt
    const dRe = ints.eRe[index] - eRe
    const dIm = ints.eIm[index] - eIm
    out[1] = ints.cqRe[index] + (level * dIm) / omega
    out[2] = ints.cqIm[index] - (level * dRe) / omega
    out[3] = ints.czRe[index] + spans.re[index] * dt
    out[4] = ints.czIm[index] + spans.im[index] * dt
  }

  /** Whole frames to move [a, b] by so that it overlaps the spans (the frame is circular). */
  function frameShift(spans: ChainSpans, a: number, b: number): number {
    if (a >= spans.end) return -frameCycles
    if (b <= spans.first) return frameCycles
    return 0
  }

  const low = new Float64Array(5)
  const high = new Float64Array(5)
  /** Integrals of the whole frame (for windows that wrap round its ends). */
  const whole = new Float64Array(5)

  /** Value of the window [a, b] (b − a at most one frame; wrapping round the frame's ends: the frame is circular). */
  function windowValue(ints: SpanIntegrals, a: number, b: number, out: WindowValue) {
    const { spans, omega } = ints
    const length = b - a
    const shift = frameShift(spans, a, b)
    a += shift
    b += shift
    let wraps = 0
    if (a < spans.first) {
      a += frameCycles
      wraps++
    }
    if (b > spans.end) {
      b -= frameCycles
      wraps++
    }
    integralTo(ints, spanAt(spans, a), a, Math.cos(omega * a), -Math.sin(omega * a), low)
    integralTo(ints, spanAt(spans, b), b, Math.cos(omega * b), -Math.sin(omega * b), high)
    if (wraps) {
      const last = spans.count
      whole[0] = ints.p[last]
      whole[1] = ints.cqRe[last]
      whole[2] = ints.cqIm[last]
      whole[3] = ints.czRe[last]
      whole[4] = ints.czIm[last]
      // [a, end) + [first, b): the window round the frame's ends, its two parts each at their own times.
      for (let k = 0; k < 5; k++) high[k] += whole[k] * wraps
    }
    out.level = (high[0] - low[0]) / length
    out.re = (2 * (high[1] - low[1]) + (high[3] - low[3])) / length
    out.im = (2 * (high[2] - low[2]) + (high[4] - low[4])) / length
  }

  /**
   * Windows of one row: `count` windows [t − half, t + half], t = `start` + x · `step` (x = 0..count−1), into
   * `levels` / `re` / `im`. Along the row the spans are followed with moving indices and e^(−jωt) rotates by a fixed
   * step, so a window costs a few multiplications; a row that runs past the frame's ends is done window by window.
   */
  function rowWindows(ints: SpanIntegrals, start: number, step: number, count: number, half: number,
    levels: Float32Array, re: Float32Array, im: Float32Array) {
    const { spans, omega } = ints
    start += frameShift(spans, start - half, start + (count - 1) * step + half)
    const firstLow = start - half
    const lastHigh = start + (count - 1) * step + half
    if (firstLow < spans.first || lastHigh > spans.end) {
      const value: WindowValue = { level: 0, re: 0, im: 0 }
      for (let x = 0; x < count; x++) {
        const t = start + x * step
        windowValue(ints, t - half, t + half, value)
        levels[x] = value.level
        re[x] = value.re
        im[x] = value.im
      }
      return
    }
    // e^(−jω(t ± half)) at x = 0, and its rotation per step.
    let lowRe = Math.cos(omega * firstLow)
    let lowIm = -Math.sin(omega * firstLow)
    let highRe = Math.cos(omega * (start + half))
    let highIm = -Math.sin(omega * (start + half))
    const rotRe = Math.cos(omega * step)
    const rotIm = -Math.sin(omega * step)
    let lowIndex = spanAt(spans, firstLow)
    let highIndex = spanAt(spans, start + half)
    const scale = 1 / (2 * half)
    const last = spans.count - 1
    const { starts, levels: spanLevels, re: spanRe, im: spanIm } = spans
    const { p, cqRe, cqIm, czRe, czIm, eRe, eIm } = ints
    const inverseOmega = 1 / omega
    for (let x = 0; x < count; x++) {
      const t = start + x * step
      const a = t - half
      const b = t + half
      while (lowIndex < last && starts[lowIndex + 1] <= a) lowIndex++
      while (highIndex < last && starts[highIndex + 1] <= b) highIndex++
      const i = lowIndex
      const k = highIndex
      if (i === k) {
        // Within one span: its own level and component (a whole period of a DC level has none).
        levels[x] = spanLevels[i]
        re[x] = spanRe[i]
        im[x] = spanIm[i]
      } else {
        // integralTo at both ends, inline (the hot loop of the model receiver).
        const dtA = a - starts[i]
        const dtB = b - starts[k]
        const levelA = spanLevels[i] * inverseOmega
        const levelB = spanLevels[k] * inverseOmega
        levels[x] = (p[k] + spanLevels[k] * dtB - p[i] - spanLevels[i] * dtA) * scale
        const qRe = cqRe[k] + levelB * (eIm[k] - highIm) - cqRe[i] - levelA * (eIm[i] - lowIm)
        const qIm = cqIm[k] - levelB * (eRe[k] - highRe) - cqIm[i] + levelA * (eRe[i] - lowRe)
        re[x] = (2 * qRe + czRe[k] + spanRe[k] * dtB - czRe[i] - spanRe[i] * dtA) * scale
        im[x] = (2 * qIm + czIm[k] + spanIm[k] * dtB - czIm[i] - spanIm[i] * dtA) * scale
      }
      const nextLowRe = lowRe * rotRe - lowIm * rotIm
      lowIm = lowRe * rotIm + lowIm * rotRe
      lowRe = nextLowRe
      const nextHighRe = highRe * rotRe - highIm * rotIm
      highIm = highRe * rotIm + highIm * rotRe
      highRe = nextHighRe
    }
  }

  return { integrate, spanAt, windowValue, rowWindows }
}
