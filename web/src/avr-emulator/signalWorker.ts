import { combineSnapshots, createBoard, type AvrRun, type Board, type CoreRunState, type FirmwareCore } from './avrRuntime'
import type { DecoderReply, DecoderRequest } from './decoderWorker'
import type { RenderPortsMessage } from '../video-driver/renderWorker'
import type { PortStreams } from '../video-driver/videoDriver'
import { videoDriver } from '../video-driver/videoStandard'

/**
 * Firmware worker: runs the encoder board in real time and drives the decoder board, which runs in its own
 * worker (decoderWorker.ts) one step behind, so both cores execute in parallel. Each step's encoder PORTD
 * writes go to the decoder as its X1 pin 20 input. Snapshots pair the decoder's state with the encoder's
 * state at the same source time, and go to the UI and straight to the render workers.
 */

type WorkerScope = {
  onmessage: ((event: MessageEvent) => void) | null
  postMessage: (message: unknown, transfer?: Transferable[]) => void
}

/** CPU cycles per millisecond (10 MHz). */
const CYCLES_PER_MS = 10_000
const LOOP_INTERVAL_MS = 16
const MAX_LOOP_ELAPSED_MS = 100
const LATE_LOOP_MS = 34
/** Steps the encoder may run ahead of the decoder worker; beyond that it waits (back-pressure). */
const MAX_DECODER_BACKLOG = 2

const scope = globalThis as unknown as WorkerScope
let encoder: Board | null = null
let decoder: Worker | null = null
let timer: number | undefined
let sourcePixels: Uint8ClampedArray | null = null
let uiFps = 25
let encHex = ''
let decHex = ''
let encEeprom = new Uint8Array(64).fill(0xff)
let decEeprom = new Uint8Array(64).fill(0xff)
let droppedFrames = 0
let droppedCycles = 0
let running: CoreRunState = { encoder: false, decoder: false }
/** Shared source time axis (the cable), in CPU cycles. */
let sourceTime = 0
/** Steps posted to the decoder worker and not done yet. */
let decoderBacklog = 0
/** Encoder time after each step the decoder has not snapshotted yet, to pair the two boards' states. */
let stepTimes: { until: number; time: number }[] = []
/** A snapshot was requested from the decoder worker and has not arrived yet. */
let snapshotPending = false
/** A forced snapshot was asked for while one was pending. */
let snapshotAgain = false
/** Backpressure: a snapshot is in flight until the UI acknowledges it was drawn. */
let awaitingAck = false
let firmwareWindowStart = performance.now()
let firmwareWindowCycles = 0
/** Render workers of the encoded / decoded panels, fed directly (not through the UI thread). */
const renderers = new Map<string, MessagePort>()

const postDecoder = (message: DecoderRequest, transfer: Transferable[] = []) => decoder?.postMessage(message, transfer)
const pixelsCopy = () => (sourcePixels ? sourcePixels.slice().buffer : undefined)

/** Ask the decoder worker for its state; the snapshot is posted when it arrives. */
const requestSnapshot = (force = false) => {
  if (!encoder) return
  // A forced snapshot (e.g. after a pause) while another is in flight: request it once that one arrives.
  if (snapshotPending) {
    snapshotAgain ||= force
    return
  }
  if (awaitingAck && !force) return
  snapshotPending = true
  // A paused decoder is shown as its latched PORTD code.
  postDecoder({ type: 'snapshot', frozen: !running.decoder })
}

const postSnapshot = (until: number, decoderPart: Extract<DecoderReply, { type: 'snapshot' }>['snapshot']) => {
  if (!encoder) return
  // The encoder state at the source time the decoder had reached (the encoder may be a step or two ahead).
  const paired = stepTimes.find((step) => step.until === until)
  stepTimes = stepTimes.filter((step) => step.until > until)
  const encoderPart = encoder.snapshot(paired?.time ?? encoder.time(), !running.encoder)

  const now = performance.now()
  const firmwareFps = firmwareWindowCycles / videoDriver.frameCycles / Math.max(0.001, (now - firmwareWindowStart) / 1000)
  firmwareWindowStart = now
  firmwareWindowCycles = 0
  const snapshot: AvrRun = combineSnapshots(encoderPart, decoderPart, firmwareFps, droppedCycles)

  // Render workers get copies (typed-array memcpy); the UI then takes the buffers without a copy.
  const ports: PortStreams = { encoder: snapshot.enc, decoder: snapshot.dec }
  for (const port of renderers.values()) port.postMessage({ type: 'ports', ports } satisfies RenderPortsMessage)
  const transfer = [snapshot.enc.at.buffer, snapshot.enc.codes.buffer, snapshot.dec.at.buffer, snapshot.dec.codes.buffer]
  scope.postMessage({ type: 'snapshot', snapshot, droppedFrames, running }, transfer)
  awaitingAck = true
}

const onDecoderMessage = ({ data: reply }: MessageEvent<DecoderReply>) => {
  if (reply.type === 'stepped') decoderBacklog = Math.max(0, decoderBacklog - 1)
  else if (reply.type === 'snapshot') {
    snapshotPending = false
    postSnapshot(reply.until, reply.snapshot)
    if (snapshotAgain) {
      snapshotAgain = false
      requestSnapshot(true)
    }
  }
}

const startRuntime = () => {
  encoder = createBoard('encoder', encHex, encEeprom)
  encoder.setSource(sourcePixels)
  decoder = new Worker(new URL('./decoderWorker.ts', import.meta.url), { type: 'module' })
  decoder.onmessage = onDecoderMessage
  const pixels = pixelsCopy()
  postDecoder({ type: 'start', hex: decHex, eeprom: [...decEeprom], pixels }, pixels ? [pixels] : [])
  sourceTime = 0
  decoderBacklog = 0
  stepTimes = []
  snapshotPending = false
  snapshotAgain = false
}

/** Advance the source time by `length` cycles: the encoder runs now, the decoder in its worker. */
const step = (length: number) => {
  if (!encoder) return
  firmwareWindowCycles += length
  sourceTime += length
  if (running.encoder) encoder.run(sourceTime, length)
  encoder.trim()
  stepTimes.push({ until: sourceTime, time: encoder.time() })
  const writes = encoder.takeWrites()
  postDecoder({ type: 'step', until: sourceTime, length, run: running.decoder, writes }, [writes.cycles.buffer, writes.codes.buffer])
  decoderBacklog++
}

const ensureLoop = () => {
  if (timer !== undefined) return
  let previous = performance.now()
  let cpuAccumulator = 0
  let lastUiSnapshot = 0

  timer = self.setInterval(() => {
    if (!encoder) return
    const now = performance.now()
    const elapsed = Math.min(MAX_LOOP_ELAPSED_MS, now - previous)
    previous = now
    if (!running.encoder && !running.decoder) {
      cpuAccumulator = 0
      return
    }

    cpuAccumulator += elapsed * CYCLES_PER_MS
    // Behind real time by more than a frame: skip the excess instead of carrying it over,
    // otherwise every later tick runs a full frame and the loop never catches up.
    if (cpuAccumulator > videoDriver.frameCycles) {
      droppedCycles += Math.floor(cpuAccumulator - videoDriver.frameCycles)
      cpuAccumulator = videoDriver.frameCycles
    }
    const cpuCycles = Math.floor(cpuAccumulator)
    // The decoder worker still has steps queued: wait for it instead of running further ahead.
    if (cpuCycles > 0 && decoderBacklog < MAX_DECODER_BACKLOG) {
      step(cpuCycles)
      cpuAccumulator -= cpuCycles
    }

    const uiInterval = uiFps === 0 ? 1000 : 1000 / uiFps
    if (now - lastUiSnapshot >= uiInterval) {
      requestSnapshot()
      lastUiSnapshot = now
    }

    if (elapsed > LATE_LOOP_MS) droppedFrames++
  }, LOOP_INTERVAL_MS)
}

scope.onmessage = (event: MessageEvent) => {
  const message = event.data as {
    type: 'configure' | 'start' | 'stop' | 'reset' | 'source' | 'fps' | 'ack' | 'renderer' | 'eeprom' | 'firmware'
    core?: FirmwareCore
    encoderHex?: string
    decoderHex?: string
    encoderEeprom?: number[]
    decoderEeprom?: number[]
    pixels?: ArrayBuffer
    fps?: number
    /** `renderer`: panel name and the port of its render worker. */
    panel?: string
    port?: MessagePort
    /** `eeprom`: new contents of `core`'s EEPROM. */
    eeprom?: number[]
    /** `firmware`: new flash image of `core`. */
    hex?: string
  }

  // eeprom: write into the running core (seen on its next EEPROM read) and keep it for later starts.
  if (message.type === 'eeprom' && message.core && message.eeprom) {
    const bytes = new Uint8Array(message.eeprom)
    if (message.core === 'encoder') {
      encEeprom = bytes
      encoder?.setEeprom(bytes)
    } else {
      decEeprom = bytes
      postDecoder({ type: 'eeprom', eeprom: message.eeprom })
    }
    requestSnapshot(true)
  }

  // firmware: reprogram flash of the running core and reset it (its EEPROM is kept).
  if (message.type === 'firmware' && message.core && message.hex) {
    if (message.core === 'encoder') {
      encHex = message.hex
      encoder?.loadFirmware(message.hex)
    } else {
      decHex = message.hex
      postDecoder({ type: 'firmware', hex: message.hex })
    }
    requestSnapshot(true)
  }

  // renderer: a (re)created render worker; replaces the previous port of that panel and gets the current frame.
  if (message.type === 'renderer' && message.panel && message.port) {
    renderers.get(message.panel)?.close()
    renderers.set(message.panel, message.port)
    requestSnapshot(true)
  }

  if (message.type === 'configure') {
    encHex = message.encoderHex ?? encHex
    decHex = message.decoderHex ?? decHex
    encEeprom = new Uint8Array(message.encoderEeprom ?? [...encEeprom])
    decEeprom = new Uint8Array(message.decoderEeprom ?? [...decEeprom])
  }

  if (message.type === 'source' && message.pixels) {
    sourcePixels = new Uint8ClampedArray(message.pixels)
    encoder?.setSource(sourcePixels)
    const pixels = pixelsCopy()
    if (pixels) postDecoder({ type: 'source', pixels }, [pixels])
    // The loop sends no snapshots while both cores are paused: send one so the output panels show the new source.
    if (!running.encoder && !running.decoder) requestSnapshot(true)
  }

  if (message.type === 'fps') {
    uiFps = message.fps ?? 25
  }

  if (message.type === 'ack') {
    awaitingAck = false
  }

  // start / stop: one core (`core`) or both; a stopped core is paused, not reset.
  if (message.type === 'start' || message.type === 'stop') {
    const cores: FirmwareCore[] = message.core ? [message.core] : ['encoder', 'decoder']
    if (message.type === 'start' && !encoder) startRuntime()
    running = { ...running, ...Object.fromEntries(cores.map((core) => [core, message.type === 'start'])) }
    if (message.type === 'start') ensureLoop()
    requestSnapshot(true)
  }

  // reset: drop both cores (and the decoder worker); the next start reloads firmware and EEPROM from reset.
  if (message.type === 'reset') {
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
    decoder?.terminate()
    decoder = null
    encoder = null
    running = { encoder: false, decoder: false }
    awaitingAck = false
    snapshotPending = false
    snapshotAgain = false
    droppedFrames = 0
    droppedCycles = 0
  }
}
