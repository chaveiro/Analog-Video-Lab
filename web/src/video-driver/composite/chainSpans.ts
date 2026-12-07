import { MAX_WAVE_SLOTS, OUTPUT, fixedVoltage, isFixedOutput, stageVoltage, type OutputCode, type StageLevels } from '../../board-driver/boardOutput'
import { switchIndexAt, type OutputChain, type OutputTimeline } from '../../board-driver/outputTimeline'

/**
 * A chain's generated signal as spans: the signal of the chain's last generator stage (a board that makes its whole
 * composite), through the board stages after it, as runs of constant value over one frame in time order, each with
 * its mean level and its colour subcarrier component, worked out from the output timelines alone (no sampling, no
 * filters). The digital model receiver (`modelReceiver.ts`) reads the syncs and the picture from them.
 *
 * Board outputs become spans by output code (`spanOf`): a DC level (`levelDac`, the 4051's fixed inputs) has no
 * subcarrier; a periodic output (`levelPair`, `levelWave`) has its mean level and the Fourier component of its wave at
 * the subcarrier frequency when its period is a whole number of subcarrier periods (else it carries no colour). A new
 * board output code needs a case in `spanOf`. Board stages after the generator act on spans as on voltages
 * (`stageVoltage`): passed, mirrored (the subcarrier inverted with the picture) or replaced (no subcarrier).
 *
 * Times are source cycles, unwrapped: a snapshot is a circular buffer whose seam is where it ends, so the spans run
 * from `first` = seam − one frame (the oldest data) to the seam, with no break in time (the subcarrier phase holds
 * across the frame's start). A timeline without a seam runs from frame time 0.
 *
 * The subcarrier is the generator's own: a board clocked at 4 × fsc (its clock within `CLOCK_MATCH` of the standard's)
 * makes its carrier from its clock, whose frequency the emulation keeps (e.g. the Phasor's crystal), so its colour
 * stays put against its own subcarrier, as on a TV whose oscillator locks to the burst; otherwise the standard's.
 */
export type ChainSpans = {
  /** Start of the first span (source cycles; negative: before the frame's start) and end of the last one (one frame
   *  later). */
  first: number
  end: number
  /** Source cycles per subcarrier period (the frequency the components are taken at). */
  subcarrier: number
  count: number
  /** Span starts (increasing; span `i` lasts until span `i + 1` starts, the last one until `end`). */
  starts: Float64Array
  /** Mean level of each span (volts). */
  levels: Float32Array
  /** Subcarrier component of each span: its signal is `level + Re{(re + j·im) · e^(jωt)}`, ω the subcarrier's angular
   *  frequency and t the unwrapped time (one time axis for every span: their phases compare directly). */
  re: Float32Array
  im: Float32Array
}

/** Empty span buffers (grown as needed; a receiver keeps one per screen). */
export const emptySpans = (): ChainSpans => ({
  first: 0, end: 0, subcarrier: 1, count: 0, starts: new Float64Array(0), levels: new Float32Array(0), re: new Float32Array(0), im: new Float32Array(0),
})

/** A board clock this close (relative) to a quarter of the standard's subcarrier period is a 4 × fsc clock. */
const CLOCK_MATCH = 1e-3

/** Periods of a periodic output this close (relative) to a whole number of subcarrier periods carry the subcarrier. */
const SUBCARRIER_MATCH = 1e-3
/** Piece lengths whose rotation is kept (more: the cache starts again). */
const MAX_ROTATIONS = 4096

/** A span's value. */
type SpanValue = { level: number; re: number; im: number }

/**
 * Span builder of a composite standard: `subcarrierCycles` = source cycles per subcarrier period of the standard,
 * `levels` = the standard levels board stages refer to.
 */
export function createChainSpans(frameCycles: number, subcarrierCycles: number, levels: StageLevels) {
  let subcarrier = subcarrierCycles
  let omega = (2 * Math.PI) / subcarrier
  const pieceValues = new Float64Array(MAX_WAVE_SLOTS)
  const pieceFractions = new Float64Array(MAX_WAVE_SLOTS)
  /** e^(−jωΔ) by piece length Δ (a board's outputs use a handful: one sin / cos each, then multiplications). */
  const rotations = new Map<number, { re: number; im: number }>()
  const rotation = (delta: number) => {
    let found = rotations.get(delta)
    if (!found) {
      if (rotations.size >= MAX_ROTATIONS) rotations.clear()
      found = { re: Math.cos(omega * delta), im: -Math.sin(omega * delta) }
      rotations.set(delta, found)
    }
    return found
  }

  /** The generator's subcarrier period (its 4 × fsc clock's, else the standard's). */
  function subcarrierOf(source: OutputTimeline): number {
    const quarter = source.clock?.period
    return quarter && Math.abs((4 * quarter) / subcarrierCycles - 1) < CLOCK_MATCH ? 4 * quarter : subcarrierCycles
  }

  /**
   * Mean and subcarrier component of a periodic, piecewise constant signal: `values[k]` for `fractions[k]` of each
   * `period` in turn, from `origin`. The subcarrier is its harmonic m = period / subcarrier period when that is whole
   * (otherwise none): (2 / period) ∫ f(t) e^(−jωt) dt over a period = Σ v_k (E(a_k) − E(b_k)) / (jπm), E(t) =
   * e^(−jωt), a_k..b_k the pieces (E(b) = E(a) · e^(−jω(b − a))).
   */
  function periodic(count: number, origin: number, period: number, out: SpanValue) {
    let mean = 0
    for (let k = 0; k < count; k++) mean += pieceValues[k] * pieceFractions[k]
    out.level = mean
    out.re = 0
    out.im = 0
    const harmonic = Math.round(period / subcarrier)
    if (harmonic < 1 || Math.abs(period / subcarrier - harmonic) > SUBCARRIER_MATCH * harmonic) return
    let aRe = Math.cos(omega * origin)
    let aIm = -Math.sin(omega * origin)
    let re = 0
    let im = 0
    for (let k = 0; k < count; k++) {
      const step = rotation(pieceFractions[k] * period)
      const bRe = aRe * step.re - aIm * step.im
      const bIm = aRe * step.im + aIm * step.re
      // (E(a) − E(b)) / j = Im(E(a) − E(b)) − j Re(E(a) − E(b))
      re += pieceValues[k] * (aIm - bIm)
      im -= pieceValues[k] * (aRe - bRe)
      aRe = bRe
      aIm = bIm
    }
    out.re = re / (Math.PI * harmonic)
    out.im = im / (Math.PI * harmonic)
  }

  /** The signal of a generator's switch `index`; `shift` = its unwrapped time − its frame time. */
  function spanOf(timeline: OutputTimeline, index: number, shift: number, out: SpanValue) {
    const code = timeline.codes[index]
    const { pair, wave } = timeline
    if (code === OUTPUT.levelPair && pair) {
      const duty = pair.duties[index]
      pieceValues[0] = timeline.levels[index]
      pieceValues[1] = pair.levels[index]
      pieceFractions[0] = duty
      pieceFractions[1] = 1 - duty
      periodic(2, pair.origins[index] + shift, pair.periods[index], out)
    } else if (code === OUTPUT.levelWave && wave) {
      const slots = wave.slots[index]
      for (let slot = 0; slot < slots; slot++) {
        pieceValues[slot] = wave.levels[index * MAX_WAVE_SLOTS + slot]
        pieceFractions[slot] = 1 / slots
      }
      periodic(slots, wave.origins[index] + shift, wave.periods[index], out)
    } else {
      out.level = isFixedOutput(code) ? fixedVoltage(code, timeline.levels[index], levels) : levels.black
      out.re = 0
      out.im = 0
    }
  }

  /**
   * The switches of `timeline` in unwrapped time order over the frame ending at `seam` (frame time): `visit(time,
   * index, shift)`, first for the switch in force at the frame's oldest point (frame time `seam`, one frame earlier;
   * the frame's last switch when none is at or before it), then the later ones of the older part (frame times after
   * the seam's, one frame earlier) and those of the newer part (frame times before it). `shift` = unwrapped − frame
   * time (−frame in the older part).
   */
  function forEachSwitch(timeline: OutputTimeline, seam: number, visit: (time: number, index: number, shift: number) => void) {
    const { at } = timeline
    const count = at.length
    if (count === 0) return
    const before = switchIndexAt(at, seam)
    visit(seam - frameCycles, before < 0 ? count - 1 : before, -frameCycles)
    for (let index = before + 1; index < count; index++) visit(at[index] - frameCycles, index, -frameCycles)
    for (let index = 0; index < count && at[index] < seam; index++) visit(at[index], index, 0)
  }

  /** Append a span (a span starting at the same time replaces the one before; an equal one extends it). */
  function append(spans: ChainSpans, time: number, level: number, re: number, im: number) {
    let count = spans.count
    if (count > 0 && spans.starts[count - 1] >= time) count--
    if (count > 0 && spans.levels[count - 1] === Math.fround(level) && spans.re[count - 1] === Math.fround(re) && spans.im[count - 1] === Math.fround(im)) {
      spans.count = count
      return
    }
    if (count === spans.starts.length) grow(spans, Math.max(1024, count * 2))
    spans.starts[count] = time
    spans.levels[count] = level
    spans.re[count] = re
    spans.im[count] = im
    spans.count = count + 1
  }

  /** A board stage after the generator on the spans: each of its switches passes, mirrors or replaces the signal. */
  function applyStage(timeline: OutputTimeline, seam: number, spans: ChainSpans) {
    if (timeline.at.length === 0) return
    // The stage as out = offset + slope · in (slope 1: passed, −1: mirrored, 0: replaced), switch by switch.
    const times: number[] = []
    const offsets: number[] = []
    const slopes: number[] = []
    forEachSwitch(timeline, seam, (time, index) => {
      const code = timeline.codes[index] as OutputCode
      const level = timeline.levels[index]
      const offset = stageVoltage(code, level, 0, levels)
      times.push(Math.max(spans.first, time))
      offsets.push(offset)
      slopes.push(stageVoltage(code, level, 1, levels) - offset)
    })
    // Input spans and stage switches merged in time order: a new span wherever either changes.
    const input = copyOf(spans)
    spans.count = 0
    let span = 0
    let stage = 0
    const emit = (time: number) => {
      const slope = slopes[stage]
      append(spans, time, offsets[stage] + slope * input.levels[span], slope * input.re[span], slope * input.im[span])
    }
    emit(spans.first)
    let nextSpan = 1
    let nextSwitch = 1
    while (nextSpan < input.count || nextSwitch < times.length) {
      const spanTime = nextSpan < input.count ? input.starts[nextSpan] : Infinity
      const switchTime = nextSwitch < times.length ? times[nextSwitch] : Infinity
      const time = Math.min(spanTime, switchTime)
      if (spanTime === time) span = nextSpan++
      if (switchTime === time) stage = nextSwitch++
      emit(time)
    }
  }

  /** The chain's spans from its generator stage `generator` on, into `spans` (its buffers reused). */
  function build(chain: OutputChain, generator: number, spans: ChainSpans): ChainSpans {
    const source = chain[generator]
    const seam = source.seam ?? frameCycles
    const own = subcarrierOf(source)
    if (own !== subcarrier) {
      subcarrier = own
      omega = (2 * Math.PI) / own
      rotations.clear()
    }
    spans.subcarrier = subcarrier
    spans.first = seam - frameCycles
    spans.end = seam
    spans.count = 0
    const value: SpanValue = { level: 0, re: 0, im: 0 }
    forEachSwitch(source, seam, (time, index, shift) => {
      spanOf(source, index, shift, value)
      append(spans, Math.max(spans.first, time), value.level, value.re, value.im)
    })
    // No switch at all: the standard's black.
    if (spans.count === 0) append(spans, spans.first, levels.black, 0, 0)
    for (let stage = generator + 1; stage < chain.length; stage++) applyStage(chain[stage], seam, spans)
    return spans
  }

  return { build }
}

function grow(spans: ChainSpans, size: number) {
  const resize = <T extends Float64Array | Float32Array>(array: T, make: (n: number) => T): T => {
    const next = make(size)
    next.set(array.subarray(0, Math.min(size, array.length)))
    return next
  }
  spans.starts = resize(spans.starts, (n) => new Float64Array(n))
  spans.levels = resize(spans.levels, (n) => new Float32Array(n))
  spans.re = resize(spans.re, (n) => new Float32Array(n))
  spans.im = resize(spans.im, (n) => new Float32Array(n))
}

/** The used part of the spans, copied (a stage reads its input while writing its output into the same buffers). */
function copyOf(spans: ChainSpans): ChainSpans {
  return {
    ...spans,
    starts: spans.starts.slice(0, spans.count),
    levels: spans.levels.slice(0, spans.count),
    re: spans.re.slice(0, spans.count),
    im: spans.im.slice(0, spans.count),
  }
}
