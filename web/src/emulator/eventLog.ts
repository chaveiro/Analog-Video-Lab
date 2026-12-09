import { MAX_WAVE_SLOTS, OUTPUT, type OutputCode } from '../drivers/board/boardOutput'
import type { OutputTimeline } from '../drivers/board/outputTimeline'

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
  /** `levelWave` data (zeros for other codes; its period and start are in `periods` / `origins`): slot count and
   *  `MAX_WAVE_SLOTS` levels per event. */
  slots = new Uint8Array(1024)
  waves = new Float32Array(1024 * MAX_WAVE_SLOTS)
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
    this.slots[index] = 0
  }

  /** A `levelWave` event: mean `level`, `slots` levels from `wave`, `period` and a period start (source cycles). */
  pushWave(cycle: number, level: number, period: number, origin: number, slots: number, wave: ArrayLike<number>) {
    this.push(cycle, OUTPUT.levelWave, level, 0, period, 0, origin)
    const index = this.end - 1
    this.slots[index] = slots
    for (let slot = 0; slot < MAX_WAVE_SLOTS; slot++) this.waves[index * MAX_WAVE_SLOTS + slot] = slot < slots ? wave[slot] : 0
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
   *  output). A frame with no switch at all is the output in force over the whole frame. */
  timeline(at: number, frameCycles: number): OutputTimeline {
    const { from, to } = this.frameRange(at, frameCycles)
    const inForce = from - 1
    const seam = inForce >= this.start && (to === from || !this.sameOutput(inForce, to - 1)) ? 1 : 0
    const count = to - from + seam
    const positions = new Float64Array(count)
    const codes = new Uint8Array(count)
    const levels = new Float32Array(count)
    if (count === 0) return { at: positions, codes, levels }
    // Frame positions rise until the events cross a frame boundary, then start again from 0: the run after the
    // boundary comes first.
    const boundary = to > from ? (Math.floor(this.cycles[from] / frameCycles) + 1) * frameCycles : at
    const split = to > from ? this.lowerBound(boundary, to, from) : to
    let hasPair = false
    let hasWave = false
    for (let index = from - seam; index < to; index++) {
      const code = this.codes[index]
      if (code === OUTPUT.levelPair) hasPair = true
      else if (code === OUTPUT.levelWave) hasWave = true
    }
    const pair = hasPair
      ? { levels: new Float32Array(count), periods: new Float64Array(count), duties: new Float32Array(count), origins: new Float64Array(count) }
      : undefined
    const wave = hasWave
      ? { levels: new Float32Array(count * MAX_WAVE_SLOTS), slots: new Uint8Array(count), periods: new Float64Array(count), origins: new Float64Array(count) }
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
      if (wave) {
        wave.slots[out] = this.slots[index]
        wave.periods[out] = this.periods[index]
        wave.origins[out] = this.origins[index] - (cycle - position)
        wave.levels.set(this.waves.subarray(index * MAX_WAVE_SLOTS, (index + 1) * MAX_WAVE_SLOTS), out * MAX_WAVE_SLOTS)
      }
      out++
    }
    for (let index = split; index < to; index++) put(index, this.cycles[index])
    if (seam) put(inForce, at - frameCycles)
    for (let index = from; index < split; index++) put(index, this.cycles[index])
    const timeline: OutputTimeline = { at: positions, codes, levels }
    if (pair) timeline.pair = pair
    if (wave) timeline.wave = wave
    return timeline
  }

  /** Events `a` and `b` set the same output. */
  private sameOutput(a: number, b: number): boolean {
    if (this.slots[a] !== this.slots[b]) return false
    for (let slot = 0; slot < this.slots[a]; slot++) if (this.waves[a * MAX_WAVE_SLOTS + slot] !== this.waves[b * MAX_WAVE_SLOTS + slot]) return false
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
    this.slots = move(this.slots, (n) => new Uint8Array(n))
    // The wave levels: `MAX_WAVE_SLOTS` per event.
    const from = this.start * MAX_WAVE_SLOTS
    const until = (this.start + count) * MAX_WAVE_SLOTS
    if (this.waves.length === size * MAX_WAVE_SLOTS) this.waves.copyWithin(0, from, until)
    else {
      const waves = new Float32Array(size * MAX_WAVE_SLOTS)
      waves.set(this.waves.subarray(from, until), 0)
      this.waves = waves
    }
    this.start = 0
    this.end = count
  }
}
