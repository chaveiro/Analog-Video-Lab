import { OUTPUT, type OutputCode } from '../board-driver/boardOutput'
import type { OutputTimeline } from '../board-driver/outputTimeline'

/**
 * A board's output switches on the source time axis, in growable typed columns (a generator board such as the
 * Phasor records tens of thousands per frame: no per-event objects). Events are appended in time order; old ones
 * are dropped from the front. `timeline` cuts one frame out as a `MuxTimeline` (frame positions, sorted).
 */
export class EventLog {
  cycles = new Float64Array(1024)
  codes = new Uint8Array(1024)
  levels = new Float32Array(1024)
  /** `levelPair` data (zeros for other codes): second level, period (source cycles), duty, period start. */
  levels2 = new Float32Array(1024)
  periods = new Float64Array(1024)
  duties = new Float32Array(1024)
  origins = new Float64Array(1024)
  start = 0
  end = 0

  get length() { return this.end - this.start }

  push(cycle: number, code: OutputCode, level: number, level2 = 0, period = 0, duty = 0, origin = 0) {
    if (this.end === this.cycles.length) this.grow()
    const index = this.end++
    this.cycles[index] = cycle
    this.codes[index] = code
    this.levels[index] = level
    this.levels2[index] = level2
    this.periods[index] = period
    this.duties[index] = duty
    this.origins[index] = origin
  }

  /** Drop the events before `cycle`, keeping `keep` of them (the newest ones, e.g. the event still in force). */
  dropBefore(cycle: number, keep = 0) {
    let first = this.start
    while (first < this.end && this.cycles[first] < cycle) first++
    this.start = Math.max(this.start, first - keep)
  }

  /** Index range [from, to) of the events in the frame ending at `at` (source cycles), and the one before it. */
  frameRange(at: number, frameCycles: number): { from: number; to: number } {
    const to = this.upperBound(at)
    const from = this.lowerBound(at - frameCycles, to)
    return { from, to }
  }

  /** Frame ending at `at` as a timeline: frame positions (cycle mod frame), sorted (`clock` / `generator` added by
   *  the caller). The pair columns are included when the frame has a `levelPair` switch. Where the older part of the
   *  frame starts (the seam: `at` mod frame), the output in force then (one frame earlier) is added as a switch when it
   *  differs from the newest one: otherwise the newest frame's output would run on into the older part until its first
   *  switch (on a line that changes from one frame to the next, e.g. a scrambling pattern, a stretch of the wrong
   *  output). */
  timeline(at: number, frameCycles: number): OutputTimeline {
    const { from, to } = this.frameRange(at, frameCycles)
    const inForce = from - 1
    const seam = inForce >= this.start && to > from && !this.sameOutput(inForce, to - 1) ? 1 : 0
    const count = to - from + seam
    const positions = new Float64Array(count)
    const codes = new Uint8Array(count)
    const levels = new Float32Array(count)
    if (count === 0) return { at: positions, codes, levels }
    // Frame positions rise until the events cross a frame boundary, then start again from 0: the run after the
    // boundary comes first.
    const boundary = (Math.floor(this.cycles[from] / frameCycles) + 1) * frameCycles
    const split = this.lowerBound(boundary, to, from)
    let hasPair = false
    for (let index = from - seam; index < to && !hasPair; index++) hasPair = this.codes[index] === OUTPUT.levelPair
    const pair = hasPair
      ? { levels: new Float32Array(count), periods: new Float64Array(count), duties: new Float32Array(count), origins: new Float64Array(count) }
      : undefined
    let out = 0
    /** Event `index` at frame time `cycle` (its own time, or the seam's for the output in force there). */
    const put = (index: number, cycle: number) => {
      const position = ((cycle % frameCycles) + frameCycles) % frameCycles
      positions[out] = position
      codes[out] = this.codes[index]
      levels[out] = this.levels[index]
      if (pair) {
        pair.levels[out] = this.levels2[index]
        pair.periods[out] = this.periods[index]
        pair.duties[out] = this.duties[index]
        // The period start moves with the event into the frame.
        pair.origins[out] = this.origins[index] - (cycle - position)
      }
      out++
    }
    for (let index = split; index < to; index++) put(index, this.cycles[index])
    if (seam) put(inForce, at - frameCycles)
    for (let index = from; index < split; index++) put(index, this.cycles[index])
    return pair ? { at: positions, codes, levels, pair } : { at: positions, codes, levels }
  }

  /** Events `a` and `b` set the same output. */
  private sameOutput(a: number, b: number): boolean {
    return this.codes[a] === this.codes[b] && this.levels[a] === this.levels[b] && this.levels2[a] === this.levels2[b]
      && this.periods[a] === this.periods[b] && this.duties[a] === this.duties[b] && this.origins[a] === this.origins[b]
  }

  /** First index in [from, to) with cycle >= `cycle`. */
  private lowerBound(cycle: number, to = this.end, from = this.start): number {
    let low = from
    let high = to
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.cycles[middle] < cycle) low = middle + 1
      else high = middle
    }
    return low
  }

  /** First index with cycle > `cycle`. */
  private upperBound(cycle: number): number {
    let low = this.start
    let high = this.end
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.cycles[middle] <= cycle) low = middle + 1
      else high = middle
    }
    return low
  }

  /** Make room at the end: compact the dropped front, doubling the columns when more than half is in use. */
  private grow() {
    const count = this.length
    const size = count * 2 > this.cycles.length ? this.cycles.length * 2 : this.cycles.length
    const move = <T extends Float64Array | Float32Array | Uint8Array>(column: T, create: (size: number) => T): T => {
      if (size === column.length) {
        column.copyWithin(0, this.start, this.end)
        return column
      }
      const next = create(size)
      next.set(column.subarray(this.start, this.end), 0)
      return next
    }
    this.cycles = move(this.cycles, (n) => new Float64Array(n))
    this.codes = move(this.codes, (n) => new Uint8Array(n))
    this.levels = move(this.levels, (n) => new Float32Array(n))
    this.levels2 = move(this.levels2, (n) => new Float32Array(n))
    this.periods = move(this.periods, (n) => new Float64Array(n))
    this.duties = move(this.duties, (n) => new Float32Array(n))
    this.origins = move(this.origins, (n) => new Float64Array(n))
    this.start = 0
    this.end = count
  }
}
