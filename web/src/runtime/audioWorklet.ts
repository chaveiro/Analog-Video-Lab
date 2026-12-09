import { AUDIO_DRIVERS } from '../drivers/audio/audioDrivers'
import type { AudioProcessor } from '../drivers/audio/audioDriver'
import { AUDIO_CHAIN_PROCESSOR, AUDIO_HISTORY_FRAMES, type AudioChainMessage, type AudioChainOptions } from '../drivers/audio/audioStage'

/**
 * A TV screen's sound, in the AudioWorklet thread: the source audio through every program on the screen's path
 * (source -> encoder -> decoder, as for the video), each stage running its audio driver on its board's recorded
 * audio controls (AudioControlTimeline, source cycles). The controls of the last emulated frame are laid on the
 * audio clock frame by frame, as the TV screens repeat the last frame's output timeline: context sample n is source
 * cycle n · cyclesPerSecond / sampleRate (mod one frame) in every stage, so all stages see the same line phase.
 * The chain runs STEPS steps per context sample, with no resampling between stages; inside a step every switch acts
 * at its exact time (the drivers integrate their RC networks analytically between the control changes), so the
 * half-line switching (32 µs), the short switch pulses and the timing between an encoder's and a decoder's pulses
 * are kept without oversampling.
 *
 * A sound generator (e.g. the Phasor's DAC: its controls are the music itself) is not looped: its controls are
 * queued as a stream in emulated time and played about two frames behind the newest snapshot, at a rate that
 * follows the emulator (slower than real time, it plays slower, a little lower, instead of repeating or cutting
 * the sound); emulated time no snapshot covered is skipped.
 */

// AudioWorkletGlobalScope (not in the DOM lib).
declare const sampleRate: number
declare const currentFrame: number
declare const currentTime: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: new (options: { processorOptions: AudioChainOptions }) => AudioWorkletProcessor): void

/** Steps per context sample: the stages pass their output to the next one at this rate (linear in between), and the
 *  anti-alias low-pass runs at it. */
const STEPS = 4
/** Low-pass before going back to the context rate (4th-order Butterworth at STEPS × the context rate): the sampling
 *  images around 31.25 kHz would otherwise fold into the audio band. */
const DECIMATION_HZ = 16_000
const BUTTERWORTH_Q = [0.5412, 1.3066]
/** Most control changes in one step (a step lasts a few µs). */
const MAX_SEGMENTS = 64
/** Generator stream: target delay behind the newest snapshot (measured as each arrives), and the most it may lag
 *  before it jumps (frames). */
const STREAM_LATENCY_FRAMES = 3
const STREAM_MAX_LAG_FRAMES = 8
/** The emulator's speed (emulated / real time) and the delay are averaged over about this long (seconds). */
const STREAM_AVERAGE_S = 3
/** Playback rate = speed × (1 + gain · delay error), the correction at most ± this; the rate eases to it at
 *  this fraction per block of 128 samples (~1.3 s): the pitch changes slowly and only with the emulator's speed. */
const STREAM_CORRECTION_GAIN = 0.1
const STREAM_MAX_CORRECTION = 0.02
const STREAM_RATE_EASING = 0.002
/** For the first seconds of a stream the rate eases faster. */
const STREAM_SETTLE_S = 2
const STREAM_SETTLE_EASING = 0.03
const STREAM_RATE = [0.5, 1.25] as const

/**
 * A sound generator's controls as a stream in emulated time (source cycles, gaps between snapshots removed): a queue
 * of changes, the time the snapshots cover up to, and the play position with the word in force there.
 */
class ControlStream {
  private times = new Float64Array(1024)
  private words = new Uint8Array(1024)
  private head = 0
  private tail = 0
  /** Emulated time covered by the snapshots so far (stream time), -1 before the first. */
  end = -1
  /** Stream time = source cycles − shift (the emulated time no snapshot covered is cut out). */
  private shift = 0
  play = 0
  bits = 0
  rate = 1
  /** Emulator speed (emulated seconds per real second) and the delay when a snapshot arrives (cycles), averaged. */
  private speed = 1
  private delay = 0
  /** Stream end and real time (s) of the last speed measurement, -1 before the first; real time it started at. */
  private measuredEnd = 0
  private measuredAt = -1
  private startedAt = 0
  /** The stream ran dry (the emulator paused or fell behind): it holds until the latency is buffered again. */
  private waiting = false
  private readonly frameCycles: number
  private readonly cyclesPerSecond: number

  constructor(frameCycles: number, cyclesPerSecond: number) {
    this.frameCycles = frameCycles
    this.cyclesPerSecond = cyclesPerSecond
  }

  /** Start afresh (a latency behind the next snapshot); the speed estimate is kept. */
  restart() {
    this.end = -1
    this.measuredAt = -1
    this.waiting = false
  }

  /** Queue the controls of a snapshot ending at source cycle `time` (`AUDIO_HISTORY_FRAMES` frames of them). */
  push(time: number, at: Float64Array, values: Uint8Array) {
    const { frameCycles } = this
    const covered = time - AUDIO_HISTORY_FRAMES * frameCycles
    const previousEnd = this.end
    let cut = false
    if (this.end < 0) {
      // First snapshot: start the latency behind its end, with the word in force there.
      this.shift = 0
      this.end = time
      this.play = time - STREAM_LATENCY_FRAMES * frameCycles
      this.head = this.tail = 0
      this.bits = values.length ? values[0] : 0
      for (let index = 0; index < at.length && at[index] <= this.play; index++) this.bits = values[index]
    } else if (covered - this.shift > this.end) {
      // Emulated time between the snapshots that neither covers: cut it out of the stream.
      this.shift = covered - this.end
      cut = true
    }
    const last = this.tail > this.head ? this.times[this.tail - 1] : this.play
    for (let index = 0; index < at.length; index++) {
      const streamTime = at[index] - this.shift
      if (streamTime > last) this.append(streamTime, values[index])
    }
    this.end = Math.max(this.end, time - this.shift)
    // The emulator's pace: stream time added per real second (gaps cut out are not counted), averaged; and the
    // delay as the snapshot arrives (the top of its sawtooth), averaged the same way.
    const now = currentTime
    const delay = this.end - this.play
    if (this.waiting && delay >= STREAM_LATENCY_FRAMES * frameCycles) this.waiting = false
    if (this.measuredAt < 0) {
      this.measuredAt = now
      this.startedAt = now
      this.measuredEnd = this.end
      this.delay = delay
    } else if (this.end === previousEnd || cut) {
      // Paused (emulated time stands still), or a gap was cut out: nothing to measure over this interval.
      this.measuredAt = now
      this.measuredEnd = this.end
    } else if (now - this.measuredAt > 0.01) {
      const elapsed = now - this.measuredAt
      const speed = (this.end - this.measuredEnd) / (elapsed * this.cyclesPerSecond)
      // Averaged over the time since the start (a quick first estimate), then over STREAM_AVERAGE_S.
      const weight = Math.min(1, elapsed / Math.min(STREAM_AVERAGE_S, now - this.startedAt))
      this.speed += (Math.min(2, Math.max(0, speed)) - this.speed) * weight
      this.delay += (delay - this.delay) * weight
      this.measuredAt = now
      this.measuredEnd = this.end
    }
  }

  private append(time: number, word: number) {
    if (this.tail === this.times.length) {
      // Full: drop the played part, and grow if still more than half full.
      const kept = this.tail - this.head
      const size = kept * 2 > this.times.length ? this.times.length * 2 : this.times.length
      const times = size === this.times.length ? this.times : new Float64Array(size)
      const words = size === this.words.length ? this.words : new Uint8Array(size)
      times.set(this.times.subarray(this.head, this.tail))
      words.set(this.words.subarray(this.head, this.tail))
      this.times = times
      this.words = words
      this.head = 0
      this.tail = kept
    }
    this.times[this.tail] = time
    this.words[this.tail++] = word
  }

  /** Once per block: play at the emulator's speed, corrected a little towards the target delay; far behind, jump to
   *  the target. */
  pace() {
    const { frameCycles } = this
    const target = STREAM_LATENCY_FRAMES * frameCycles
    if (this.end - this.play > STREAM_MAX_LAG_FRAMES * frameCycles) {
      this.play = this.end - target
      while (this.head < this.tail && this.times[this.head] <= this.play) this.bits = this.words[this.head++]
      this.delay = target
    }
    const correction = Math.min(STREAM_MAX_CORRECTION, Math.max(-STREAM_MAX_CORRECTION, STREAM_CORRECTION_GAIN * (this.delay - target) / target))
    const wanted = Math.min(STREAM_RATE[1], Math.max(STREAM_RATE[0], this.speed * (1 + correction)))
    // The first seconds of a stream settle faster (its first speed estimate comes in quickly).
    const easing = this.measuredAt >= 0 && currentTime - this.startedAt < STREAM_SETTLE_S ? STREAM_SETTLE_EASING : STREAM_RATE_EASING
    this.rate += (wanted - this.rate) * easing
  }

  /** The next step (`stepCycles` at the playback rate, never past the covered time) into `ends` / `bits`. */
  segments(stepCycles: number, ends: Float64Array, bits: Uint8Array): number {
    if (this.waiting) {
      ends[0] = 1
      bits[0] = this.bits
      return 1
    }
    const length = stepCycles * this.rate
    const start = this.play
    const stop = Math.min(this.end, start + length)
    let from = start
    let count = 0
    while (this.head < this.tail && this.times[this.head] < stop) {
      const at = this.times[this.head]
      if (at > from && count < MAX_SEGMENTS - 1) {
        ends[count] = (at - start) / length
        bits[count++] = this.bits
        from = at
      }
      this.bits = this.words[this.head++]
    }
    ends[count] = 1
    bits[count++] = this.bits
    this.play = Math.max(start, stop)
    if (this.play >= this.end) this.waiting = true
    return count
  }
}

type Biquad = { b0: number; b1: number; b2: number; a1: number; a2: number }

/** RBJ cookbook low-pass. */
function lowPass(rate: number, hz: number, q: number): Biquad {
  const w = (2 * Math.PI * hz) / rate
  const alpha = Math.sin(w) / (2 * q)
  const a0 = 1 + alpha
  const b1 = (1 - Math.cos(w)) / a0
  return { b0: b1 / 2, b1, b2: b1 / 2, a1: (-2 * Math.cos(w)) / a0, a2: (1 - alpha) / a0 }
}

type Stage = {
  driver: string
  mode: 'off' | 'through' | 'controls'
  /** The frame's control changes: frame phase (source cycles from the frame start, ascending) and the new word. */
  times: Float64Array
  values: Uint8Array
  /** Frame phase of the frame start on the audio clock (source cycles mod one frame). */
  offset: number
  /** The processor (its filter state) of the board's audio path. */
  processor: AudioProcessor | null
  /** Walk through the frame: current phase, control word in force and the next change. */
  phase: number
  bits: number
  next: number
  /** The chain's [left, right] at the end of the previous step, into this stage. */
  input: Float64Array
  /** The processor's output: end [left, right], mean [left, right]. */
  output: Float64Array
  /** A sound generator: its controls as a stream instead of the looped frame. */
  stream: ControlStream | null
}

class AudioChain extends AudioWorkletProcessor {
  private readonly stages: Stage[]
  /** Source cycles per step, and its length in seconds. */
  private readonly stepCycles: number
  private readonly stepSeconds = 1 / (sampleRate * STEPS)
  private readonly frameCycles: number
  /** The source's last [left, right] sample (the input runs linearly between samples). */
  private readonly previous = new Float64Array(2)
  /** The source at the end of the current step, then each stage's output: [left, right]. */
  private readonly chain = new Float64Array(2)
  /** The control changes of one step, for a processor: fraction of the step where each segment ends, its word. */
  private readonly ends = new Float64Array(MAX_SEGMENTS)
  private readonly bits = new Uint8Array(MAX_SEGMENTS)
  private readonly decimation = BUTTERWORTH_Q.map((q) => lowPass(sampleRate * STEPS, DECIMATION_HZ, q))
  /** Per channel: x1, x2, y1, y2 of each decimation biquad. */
  private readonly decimationState = [0, 1].map(() => new Float64Array(4 * BUTTERWORTH_Q.length))
  /** Per channel: the chain's mean over each step of the block. */
  private means = [new Float64Array(0), new Float64Array(0)]
  /** Off while nobody hears the chain or shows it on the scope: silence, no processing. */
  private active = true
  /** A stage makes its own sound (a generator driver): the chain runs without an input, from silence. */
  private readonly generator: boolean
  private silence = new Float32Array(0)

  constructor({ processorOptions }: { processorOptions: AudioChainOptions }) {
    super()
    this.frameCycles = processorOptions.frameCycles
    this.stepCycles = processorOptions.cyclesPerSecond / (sampleRate * STEPS)
    this.generator = processorOptions.stages.some((stage) => AUDIO_DRIVERS[stage.driver]?.generator === true)
    this.stages = processorOptions.stages.map((stage) => ({
      driver: stage.driver,
      mode: 'off',
      times: new Float64Array(0),
      values: new Uint8Array(0),
      offset: 0,
      processor: null,
      phase: 0,
      bits: 0,
      next: 0,
      input: new Float64Array(2),
      output: new Float64Array(4),
      stream: AUDIO_DRIVERS[stage.driver]?.generator ? new ControlStream(processorOptions.frameCycles, processorOptions.cyclesPerSecond) : null,
    }))
    this.port.onmessage = ({ data }: MessageEvent<AudioChainMessage>) => this.receive(data)
  }

  private receive(message: AudioChainMessage) {
    if (message.type === 'active') {
      // A chain that starts again starts its streams afresh, a latency behind the next snapshot.
      if (message.on && !this.active) for (const stage of this.stages) stage.stream?.restart()
      this.active = message.on
      return
    }
    const stage = this.stages[message.stage]
    if (!stage) return
    if (message.type !== 'controls') {
      stage.mode = message.type
      stage.stream?.restart()
      return
    }
    const { time, at, values } = message
    const count = values.length
    if (count === 0) {
      stage.mode = 'through'
      return
    }
    if (stage.stream) {
      stage.stream.push(time, at, values)
      stage.mode = 'controls'
      return
    }
    // Looped: the last frame, from the change in force at its start.
    const { frameCycles } = this
    const frameStart = time - frameCycles
    let first = 0
    while (first + 1 < count && at[first + 1] <= frameStart) first++
    stage.times = Float64Array.from(at.subarray(first), (cycle) => Math.min(frameCycles, Math.max(0, cycle - frameStart)))
    stage.values = values.slice(first)
    stage.offset = ((frameStart % frameCycles) + frameCycles) % frameCycles
    stage.mode = 'controls'
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const channels = outputs[0]
    let input = inputs[0] ?? []
    if (!input[0] && this.generator) {
      if (this.silence.length !== channels[0].length) this.silence = new Float32Array(channels[0].length)
      input = [this.silence]
    }
    if (!this.active || this.stages.some((stage) => stage.mode === 'off') || !input[0]) {
      for (const output of channels) output.fill(0)
      return true
    }
    if (!this.stages.some((stage) => stage.mode === 'controls' && AUDIO_DRIVERS[stage.driver])) {
      for (const [channel, output] of channels.entries()) output.set(input[channel] ?? input[0])
      return true
    }
    const left = input[0]
    const right = input[1] ?? left
    const length = left.length * STEPS
    if (this.means[0].length !== length) this.means = [new Float64Array(length), new Float64Array(length)]
    const [meanLeft, meanRight] = this.means
    const { stages, chain, previous, ends, bits, stepSeconds } = this

    // Each stage's place in its control timeline at the start of the block (a new timeline may have arrived).
    const firstCycle = currentFrame * STEPS * this.stepCycles
    const active: { stage: Stage; processor: AudioProcessor }[] = []
    for (const stage of stages) {
      const driver = AUDIO_DRIVERS[stage.driver]
      if (stage.mode !== 'controls' || !driver) continue
      if (stage.stream) stage.stream.pace()
      else this.seek(stage, firstCycle)
      active.push({ stage, processor: (stage.processor ??= driver.createProcessor()) })
    }

    for (let index = 0; index < left.length; index++) {
      const fromLeft = previous[0]
      const fromRight = previous[1]
      const stepLeft = (left[index] - fromLeft) / STEPS
      const stepRight = (right[index] - fromRight) / STEPS
      for (let step = 0; step < STEPS; step++) {
        // The source runs linearly between its samples.
        chain[0] = fromLeft + stepLeft * (step + 1)
        chain[1] = fromRight + stepRight * (step + 1)
        let averageLeft = chain[0] - stepLeft / 2
        let averageRight = chain[1] - stepRight / 2
        for (const { stage, processor } of active) {
          const count = stage.stream ? stage.stream.segments(this.stepCycles, ends, bits) : this.segments(stage)
          const { input, output } = stage
          processor.step(input, chain, stepSeconds, ends, bits, count, output)
          input[0] = chain[0]
          input[1] = chain[1]
          chain[0] = output[0]
          chain[1] = output[1]
          averageLeft = output[2]
          averageRight = output[3]
        }
        meanLeft[index * STEPS + step] = averageLeft
        meanRight[index * STEPS + step] = averageRight
      }
      previous[0] = left[index]
      previous[1] = right[index]
    }

    const [outLeft, outRight] = channels
    this.downsample(0, meanLeft, outLeft)
    if (outRight) this.downsample(1, meanRight, outRight)
    for (const output of channels.slice(2)) output.set(outLeft)
    return true
  }

  /** Put a stage at its frame phase for source cycle `cycle`: the control word in force and the next change. */
  private seek(stage: Stage, cycle: number) {
    const { frameCycles } = this
    const { times, values } = stage
    const phase = (((cycle - stage.offset) % frameCycles) + frameCycles) % frameCycles
    // First change after the phase (binary search); before the first change the frame holds its last word.
    let low = 0
    let high = times.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (times[middle] <= phase) low = middle + 1
      else high = middle
    }
    stage.phase = phase
    stage.next = low
    stage.bits = values[low > 0 ? low - 1 : values.length - 1]
  }

  /** The control segments of the stage's next step into `ends` / `bits`, at their exact times; returns their count. */
  private segments(stage: Stage): number {
    const { frameCycles, stepCycles, ends, bits } = this
    const { times, values } = stage
    let base = stage.phase
    let from = base
    let end = base + stepCycles
    let count = 0
    for (;;) {
      const limit = Math.min(end, frameCycles)
      while (stage.next < times.length && times[stage.next] < limit) {
        const at = times[stage.next]
        if (at > from && count < MAX_SEGMENTS - 1) {
          ends[count] = (at - base) / stepCycles
          bits[count++] = stage.bits
          from = at
        }
        stage.bits = values[stage.next++]
      }
      if (end < frameCycles) break
      // The timeline repeats frame by frame: on to the start of the frame.
      end -= frameCycles
      from -= frameCycles
      base -= frameCycles
      stage.next = 0
    }
    ends[count] = 1
    bits[count++] = stage.bits
    stage.phase = end
    return count
  }

  /** Back to the context rate: the anti-alias low-pass at the step rate, then the mean of each sample's steps. */
  private downsample(channel: number, means: Float64Array, output: Float32Array) {
    const state = this.decimationState[channel]
    for (const [stage, { b0, b1, b2, a1, a2 }] of this.decimation.entries()) {
      const at = stage * 4
      let x1 = state[at], x2 = state[at + 1], y1 = state[at + 2], y2 = state[at + 3]
      for (let index = 0; index < means.length; index++) {
        const x = means[index]
        const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2 = x1; x1 = x; y2 = y1; y1 = y
        means[index] = y
      }
      state[at] = x1; state[at + 1] = x2; state[at + 2] = y1; state[at + 3] = y2
    }
    for (let index = 0; index < output.length; index++) {
      let sum = 0
      for (let step = 0; step < STEPS; step++) sum += means[index * STEPS + step]
      output[index] = sum / STEPS
    }
  }
}

registerProcessor(AUDIO_CHAIN_PROCESSOR, AudioChain)
