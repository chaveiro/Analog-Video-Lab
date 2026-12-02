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

/** Processor rate = context rate × OVERSAMPLE (192 kHz at 48 kHz: 6 samples per half line). */
const OVERSAMPLE = 4
/** Control table resolution, in source cycles (0.5 µs at 10 MHz). */
const TABLE_STEP = 5

type Stage = {
  driver: string
  mode: 'off' | 'through' | 'controls'
  /** Control word per TABLE_STEP over one frame, starting at frame phase `offset` (source cycles). */
  table: Uint8Array
  offset: number
  /** One processor per channel (each keeps its filter state). */
  processors: AudioProcessor[]
}

class AudioChain extends AudioWorkletProcessor {
  private readonly stages: Stage[]
  private readonly cyclesPerSample: number
  private readonly frameCycles: number
  /** Per channel: the last input sample (for the interpolation). */
  private readonly previous: number[] = []
  private signal = new Float32Array(0)
  private processed = new Float32Array(0)
  private controls = new Uint8Array(0)

  constructor({ processorOptions }: { processorOptions: AudioChainOptions }) {
    super()
    this.frameCycles = processorOptions.frameCycles
    this.cyclesPerSample = processorOptions.cyclesPerSecond / (sampleRate * OVERSAMPLE)
    this.stages = processorOptions.stages.map((stage) => ({
      driver: stage.driver,
      mode: 'off',
      table: new Uint8Array(Math.ceil(this.frameCycles / TABLE_STEP)),
      offset: 0,
      processors: [],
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
    const silent = this.stages.some((stage) => stage.mode === 'off')
    for (const [channel, output] of outputs[0].entries()) {
      const samples = input[channel] ?? input[0]
      if (silent || !samples) output.fill(0)
      else this.processChannel(channel, samples, output)
    }
    return true
  }

  private processChannel(channel: number, input: Float32Array, output: Float32Array) {
    const length = input.length * OVERSAMPLE
    if (this.signal.length !== length) {
      this.signal = new Float32Array(length)
      this.processed = new Float32Array(length)
      this.controls = new Uint8Array(length)
    }
    const { frameCycles, cyclesPerSample } = this
    let { signal, processed } = this
    const { controls } = this

    // Linear interpolation up to the processor rate.
    let last = this.previous[channel] ?? 0
    for (let index = 0; index < input.length; index++) {
      const sample = input[index]
      for (let step = 0; step < OVERSAMPLE; step++) signal[index * OVERSAMPLE + step] = last + ((sample - last) * (step + 1)) / OVERSAMPLE
      last = sample
    }
    this.previous[channel] = last

    // Each stage on the same sub-sample clock.
    const firstCycle = currentFrame * OVERSAMPLE * cyclesPerSample
    for (const stage of this.stages) {
      const driver = AUDIO_DRIVERS[stage.driver]
      if (stage.mode !== 'controls' || !driver) continue
      for (let at = 0; at < length; at++) {
        const phase = (((firstCycle + at * cyclesPerSample - stage.offset) % frameCycles) + frameCycles) % frameCycles
        controls[at] = stage.table[Math.floor(phase / TABLE_STEP)] ?? 0
      }
      stage.processors[channel] ??= driver.createProcessor(sampleRate * OVERSAMPLE)
      stage.processors[channel].process(signal, processed, controls)
      ;[signal, processed] = [processed, signal]
    }
    this.signal = signal
    this.processed = processed

    // Back to the context rate: the mean of each OVERSAMPLE block (box low-pass).
    for (let index = 0; index < output.length; index++) {
      let sum = 0
      for (let step = 0; step < OVERSAMPLE; step++) sum += signal[index * OVERSAMPLE + step]
      output[index] = sum / OVERSAMPLE
    }
  }
}

registerProcessor(AUDIO_CHAIN_PROCESSOR, AudioChain)
