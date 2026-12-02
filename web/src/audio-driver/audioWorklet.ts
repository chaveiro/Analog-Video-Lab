import { AUDIO_DRIVERS } from './audioDrivers'
import type { AudioProcessor } from './audioDriver'
import { AUDIO_CHAIN_PROCESSOR, type AudioChainMessage, type AudioChainOptions } from './audioStage'

/**
 * A TV screen's sound, in the AudioWorklet thread: the source audio through every program on the screen's path
 * (source -> encoder -> decoder, as for the video), each stage running its audio driver on its board's recorded
 * audio controls (AudioControlTimeline, source cycles). The controls of the last emulated frame are laid on the
 * audio clock frame by frame, as the TV screens repeat the last frame's mux timeline: context sample n is source
 * cycle n · cyclesPerSecond / sampleRate (mod one frame) in every stage, so all stages see the same line phase.
 * The whole chain runs at OVERSAMPLE times the context rate, with no resampling between stages: the half-line
 * switching (32 µs), the short switch pulses and the timing between an encoder's and a decoder's pulses are kept.
 */

// AudioWorkletGlobalScope (not in the DOM lib).
declare const sampleRate: number
declare const currentFrame: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: new (options: { processorOptions: AudioChainOptions }) => AudioWorkletProcessor): void

/** Processor rate = context rate × OVERSAMPLE (1.536 MHz at 48 kHz: 0.65 µs steps, so short switch pulses keep their
 *  length; at 4× the 5.2 µs steps beat with the line rate into audible tones). */
const OVERSAMPLE = 32
/** Control table resolution, in source cycles (0.5 µs at 10 MHz). */
const TABLE_STEP = 5
/** Low-pass before going back to the context rate (4th-order Butterworth, run at DECIMATION_RATE × the context
 *  rate after a box mean): the sampling images around 31.25 kHz would otherwise fold into the audio band. */
const DECIMATION_HZ = 16_000
const DECIMATION_RATE = 4
const BUTTERWORTH_Q = [0.5412, 1.3066]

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
  /** Control word per TABLE_STEP over one frame, starting at frame phase `offset` (source cycles). */
  table: Uint8Array
  offset: number
  /** The processor (its filter state) of the board's audio path. */
  processor: AudioProcessor | null
  /** Control word per processor sample of the current block. */
  controls: Uint8Array
}

class AudioChain extends AudioWorkletProcessor {
  private readonly stages: Stage[]
  private readonly cyclesPerSample: number
  private readonly frameCycles: number
  /** Per channel (left, right): the last input sample (for the interpolation). */
  private readonly previous = [0, 0]
  private readonly decimation = BUTTERWORTH_Q.map((q) => lowPass(sampleRate * DECIMATION_RATE, DECIMATION_HZ, q))
  /** Per channel: x1, x2, y1, y2 of each decimation biquad. */
  private readonly decimationState = [0, 1].map(() => new Float64Array(4 * BUTTERWORTH_Q.length))
  /** Per channel, processor-rate buffers: the signal into a stage and its output. */
  private signal = [new Float32Array(0), new Float32Array(0)]
  private processed = [new Float32Array(0), new Float32Array(0)]
  private reduced = new Float64Array(0)

  constructor({ processorOptions }: { processorOptions: AudioChainOptions }) {
    super()
    this.frameCycles = processorOptions.frameCycles
    this.cyclesPerSample = processorOptions.cyclesPerSecond / (sampleRate * OVERSAMPLE)
    this.stages = processorOptions.stages.map((stage) => ({
      driver: stage.driver,
      mode: 'off',
      table: new Uint8Array(Math.ceil(this.frameCycles / TABLE_STEP)),
      offset: 0,
      processor: null,
      controls: new Uint8Array(0),
    }))
    this.port.onmessage = ({ data }: MessageEvent<AudioChainMessage>) => this.receive(data)
  }

  private receive(message: AudioChainMessage) {
    const stage = this.stages[message.stage]
    if (!stage) return
    if (message.type !== 'controls') {
      stage.mode = message.type
      return
    }
    const { time, at, values } = message
    const count = values.length
    if (count === 0) {
      stage.mode = 'through'
      return
    }
    const { table } = stage
    const { frameCycles } = this
    const frameStart = time - frameCycles
    const slot = (cycle: number) => Math.min(table.length, Math.max(0, Math.round((cycle - frameStart) / TABLE_STEP)))
    // Before the first change the frame holds the last value (the timeline repeats frame by frame).
    table.fill(values[count - 1], 0, slot(at[0]))
    for (let index = 0; index < count; index++) {
      const from = slot(at[index])
      const to = index + 1 < count ? slot(at[index + 1]) : table.length
      if (to > from) table.fill(values[index], from, to)
    }
    stage.offset = ((frameStart % frameCycles) + frameCycles) % frameCycles
    stage.mode = 'controls'
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]
    const channels = outputs[0]
    if (this.stages.some((stage) => stage.mode === 'off') || !input[0]) {
      for (const output of channels) output.fill(0)
      return true
    }
    if (!this.stages.some((stage) => stage.mode === 'controls' && AUDIO_DRIVERS[stage.driver])) {
      for (const [channel, output] of channels.entries()) output.set(input[channel] ?? input[0])
      return true
    }
    this.stageControls(input[0].length * OVERSAMPLE)
    // Left and right; a mono source (or a block where every stage sends its processed, mono path) runs once.
    const left = input[0]
    const right = input[1] ?? left
    const [outLeft, outRight] = channels
    const stereo = this.processStereo(left, right, !sameSamples(left, right), outLeft, outRight ?? outLeft)
    if (!stereo && outRight) outRight.set(outLeft)
    for (const output of channels.slice(2)) output.set(outLeft)
    return true
  }

  /** Each stage's controls over this block, on the same sub-sample clock. */
  private stageControls(length: number) {
    const { frameCycles, cyclesPerSample } = this
    const firstCycle = currentFrame * OVERSAMPLE * cyclesPerSample
    for (const stage of this.stages) {
      if (stage.mode !== 'controls') continue
      if (stage.controls.length !== length) stage.controls = new Uint8Array(length)
      const { controls, table } = stage
      let phase = (((firstCycle - stage.offset) % frameCycles) + frameCycles) % frameCycles
      for (let at = 0; at < length; at++) {
        controls[at] = table[Math.floor(phase / TABLE_STEP)] ?? 0
        phase += cyclesPerSample
        if (phase >= frameCycles) phase -= frameCycles
      }
    }
  }

  /**
   * Both channels through the stages at the processor rate and back. `stereo` false: the channels are equal, one
   * runs (and the right channel's filter states follow the left). Returns whether the outputs differ.
   */
  private processStereo(left: Float32Array, right: Float32Array, stereo: boolean, outLeft: Float32Array, outRight: Float32Array): boolean {
    const length = left.length * OVERSAMPLE
    if (this.signal[0].length !== length) {
      this.signal = [new Float32Array(length), new Float32Array(length)]
      this.processed = [new Float32Array(length), new Float32Array(length)]
    }
    let [signalLeft, signalRight] = this.signal
    let [processedLeft, processedRight] = this.processed

    this.upsample(0, left, signalLeft)
    if (stereo) this.upsample(1, right, signalRight)
    else this.previous[1] = this.previous[0]

    for (const stage of this.stages) {
      const driver = AUDIO_DRIVERS[stage.driver]
      if (stage.mode !== 'controls' || !driver) continue
      stage.processor ??= driver.createProcessor(sampleRate * OVERSAMPLE)
      // A stage that sends its processed (mono) path all through makes the channels equal again.
      stereo = stage.processor.process(signalLeft, stereo ? signalRight : signalLeft, processedLeft, stereo ? processedRight : processedLeft, stage.controls) && stereo
      ;[signalLeft, processedLeft] = [processedLeft, signalLeft]
      ;[signalRight, processedRight] = [processedRight, signalRight]
    }
    this.signal = [signalLeft, signalRight]
    this.processed = [processedLeft, processedRight]

    this.downsample(0, signalLeft, outLeft)
    if (stereo) this.downsample(1, signalRight, outRight)
    else this.decimationState[1].set(this.decimationState[0])
    return stereo
  }

  /** Linear interpolation up to the processor rate. */
  private upsample(channel: number, input: Float32Array, signal: Float32Array) {
    let last = this.previous[channel]
    for (let index = 0; index < input.length; index++) {
      const sample = input[index]
      for (let step = 0; step < OVERSAMPLE; step++) signal[index * OVERSAMPLE + step] = last + ((sample - last) * (step + 1)) / OVERSAMPLE
      last = sample
    }
    this.previous[channel] = last
  }

  /** Back to the context rate: a box mean down to DECIMATION_RATE ×, the anti-alias low-pass, a box mean again. */
  private downsample(channel: number, signal: Float32Array, output: Float32Array) {
    const box = OVERSAMPLE / DECIMATION_RATE
    const reducedLength = output.length * DECIMATION_RATE
    if (this.reduced.length !== reducedLength) this.reduced = new Float64Array(reducedLength)
    const { reduced } = this
    for (let index = 0; index < reducedLength; index++) {
      let sum = 0
      for (let step = 0; step < box; step++) sum += signal[index * box + step]
      reduced[index] = sum / box
    }
    const state = this.decimationState[channel]
    for (const [stage, { b0, b1, b2, a1, a2 }] of this.decimation.entries()) {
      const at = stage * 4
      let x1 = state[at], x2 = state[at + 1], y1 = state[at + 2], y2 = state[at + 3]
      for (let index = 0; index < reducedLength; index++) {
        const x = reduced[index]
        const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2 = x1; x1 = x; y2 = y1; y1 = y
        reduced[index] = y
      }
      state[at] = x1; state[at + 1] = x2; state[at + 2] = y1; state[at + 3] = y2
    }
    for (let index = 0; index < output.length; index++) {
      let sum = 0
      for (let step = 0; step < DECIMATION_RATE; step++) sum += reduced[index * DECIMATION_RATE + step]
      output[index] = sum / DECIMATION_RATE
    }
  }
}

function sameSamples(a: Float32Array, b: Float32Array): boolean {
  if (a === b) return true
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false
  return true
}

registerProcessor(AUDIO_CHAIN_PROCESSOR, AudioChain)
