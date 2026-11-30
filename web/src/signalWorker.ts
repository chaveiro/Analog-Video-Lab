import { createFirmwareRuntime, type AvrRun, type CoreRunState, type FirmwareCore, type FirmwareRuntime } from './avrRuntime'
import type { RenderPortsMessage } from './renderWorker'
import type { PortStreams } from './videoDriver'
import { videoDriver } from './videoStandard'

type WorkerScope = {
  onmessage: ((event: MessageEvent) => void) | null
  postMessage: (message: unknown, transfer?: Transferable[]) => void
}

/** CPU cycles per millisecond (10 MHz). */
const CYCLES_PER_MS = 10_000
const LOOP_INTERVAL_MS = 16
const MAX_LOOP_ELAPSED_MS = 100
const LATE_LOOP_MS = 34

const scope = globalThis as unknown as WorkerScope
let runtime: FirmwareRuntime | null = null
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
/** Backpressure: a snapshot is in flight until the UI acknowledges it was drawn. */
let awaitingAck = false
/** Render workers of the encoded / decoded panels, fed directly (not through the UI thread). */
const renderers = new Map<string, MessagePort>()

const postSnapshot = (force = false) => {
  if (!runtime || (awaitingAck && !force)) return
  const snapshot: AvrRun = runtime.snapshot()
  const measured = { ...snapshot, droppedCycles: snapshot.droppedCycles + droppedCycles }
  // Render workers get copies (typed-array memcpy); the UI then takes the buffers without a copy.
  const ports: PortStreams = { encoder: snapshot.enc, decoder: snapshot.dec }
  for (const port of renderers.values()) port.postMessage({ type: 'ports', ports } satisfies RenderPortsMessage)
  const transfer = [snapshot.enc.at.buffer, snapshot.enc.codes.buffer, snapshot.dec.at.buffer, snapshot.dec.codes.buffer]
  scope.postMessage({ type: 'snapshot', snapshot: measured, droppedFrames, running }, transfer)
  awaitingAck = true
}

const ensureLoop = () => {
  if (timer !== undefined) return
  let previous = performance.now()
  let cpuAccumulator = 0
  let lastUiSnapshot = 0

  timer = self.setInterval(() => {
    if (!runtime) return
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
    if (cpuCycles > 0) {
      runtime.step(cpuCycles, sourcePixels, running)
      cpuAccumulator -= cpuCycles
    }

    const uiInterval = uiFps === 0 ? 1000 : 1000 / uiFps
    if (now - lastUiSnapshot >= uiInterval) {
      postSnapshot()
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
    if (message.core === 'encoder') encEeprom = bytes; else decEeprom = bytes
    runtime?.setEeprom(message.core, bytes)
    postSnapshot(true)
  }

  // firmware: reprogram flash of the running core and reset it (its EEPROM is kept).
  if (message.type === 'firmware' && message.core && message.hex) {
    if (message.core === 'encoder') encHex = message.hex; else decHex = message.hex
    runtime?.loadFirmware(message.core, message.hex)
    postSnapshot(true)
  }

  // renderer: a (re)created render worker; replaces the previous port of that panel and gets the current frame.
  if (message.type === 'renderer' && message.panel && message.port) {
    renderers.get(message.panel)?.close()
    renderers.set(message.panel, message.port)
    postSnapshot(true)
  }

  if (message.type === 'configure') {
    encHex = message.encoderHex ?? encHex
    decHex = message.decoderHex ?? decHex
    encEeprom = new Uint8Array(message.encoderEeprom ?? [...encEeprom])
    decEeprom = new Uint8Array(message.decoderEeprom ?? [...decEeprom])
  }

  if (message.type === 'source' && message.pixels) {
    sourcePixels = new Uint8ClampedArray(message.pixels)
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
    if (message.type === 'start' && !runtime) runtime = createFirmwareRuntime(encHex, decHex, encEeprom, decEeprom)
    running = { ...running, ...Object.fromEntries(cores.map((core) => [core, message.type === 'start'])) }
    if (message.type === 'start') ensureLoop()
    postSnapshot(true)
  }

  // reset: drop both cores; the next start reloads firmware and EEPROM from reset.
  if (message.type === 'reset') {
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
    runtime = null
    running = { encoder: false, decoder: false }
    awaitingAck = false
    droppedFrames = 0
    droppedCycles = 0
  }
}
