import type { BoardReply, BoardRequest, SourceBuffers } from './boardWorker'
import type { BoardSnapshot, OutputWrites } from './avrBoard'
import type { LabSnapshot, RunState, RuntimeProgram } from './labRuntime'
import type { RenderTimelinesMessage } from '../video-driver/renderWorker'
import type { EncodedFrame } from '../video-driver/encoderWorker'
import type { OutputTimeline } from '../board-driver/outputTimeline'
import { NO_SOURCE, type SourceInput, type SourceSignal } from '../video-driver/videoDriver'
import { DEFAULT_VIDEO_DRIVER, videoDriverFor } from '../video-driver/videoDrivers'
import { sourceOn } from '../video-driver/foreignSource'

/**
 * Firmware worker: the real-time loop and the signal path between the boards of the loaded firmware. Every
 * program runs in its own board worker (boardWorker.ts). Each step advances the shared source time; a board
 * gets the step once every board upstream of it has finished it, with their mux switches as its video input,
 * so the boards of a chain run in parallel, each a step behind the one feeding it. Snapshots take every board
 * at the last step all of them finished, and go to the UI and straight to the render workers.
 */

type WorkerScope = {
  onmessage: ((event: MessageEvent<LabRequest>) => void) | null
  postMessage: (message: LabReply, transfer?: Transferable[]) => void
}

/** UI → firmware worker. */
export type LabRequest =
  | { type: 'configure'; driver: string; programs: RuntimeProgram[] }
  /** The same boards in another chain (reordered, some removed, new ones chained): boards kept run on with their
   *  state, new ones start (running if the others run), removed ones stop. */
  | { type: 'rewire'; programs: RuntimeProgram[] }
  /** Start or pause one program (`id`) or all; a paused board keeps its state. */
  | { type: 'start' | 'stop'; id?: string }
  /** Drop every board; the next start reloads flash and EEPROM. */
  | { type: 'reset' }
  /** Source frame (RGBA raster; null = no source, the default grey picture) and how its composite is made. */
  | { type: 'source'; pixels: ArrayBuffer | null; signal: SourceSignal }
  /** The port the page's source encoder sends its frames on (`EncodedFrame`). */
  | { type: 'encoder'; port: MessagePort }
  | { type: 'fps'; fps: number }
  | { type: 'ack' }
  /** A (re)created render worker of a TV screen (the program id it shows). */
  | { type: 'renderer'; screen: string; port: MessagePort }
  | { type: 'eeprom'; id: string; eeprom: number[] }
  | { type: 'firmware'; id: string; hex: string }
  /** Whether snapshots carry each board's CPU state (only while the CPU stats view is open). */
  | { type: 'details'; status: boolean }
  /** Virtual joystick controls held down (keymapDriver.ts), for every board's buttons. */
  | { type: 'controls'; controls: number }

/** Firmware worker → UI. */
export type LabReply = { type: 'snapshot'; snapshot: LabSnapshot; droppedFrames: number; running: RunState }
  | { type: 'error'; message: string }

const LOOP_INTERVAL_MS = 16
const MAX_LOOP_ELAPSED_MS = 100
const LATE_LOOP_MS = 34
/** Steps in flight beyond the chain depth; beyond that the loop waits (back-pressure). */
const STEP_SLACK = 2

type StepState = { until: number; length: number; writes: Map<string, OutputWrites>; posted: Set<string>; done: Set<string> }

const scope = globalThis as unknown as WorkerScope
let driverName = DEFAULT_VIDEO_DRIVER
let driver = videoDriverFor(driverName)
let programs: RuntimeProgram[] = []
let workers: Map<string, Worker> | null = null
/** Changes on every (re)start, so replies of terminated workers are ignored. */
let generation = 0
let timer: number | undefined
let sourcePixels: Uint8ClampedArray | null = null
let sourceSignal: SourceSignal = 'model'
/** What the boards' video inputs get: the raster (signal model) or the last encoded frame. */
let sourceInput: SourceInput = NO_SOURCE
/** The video driver of `sourceInput.encoded` (the page encoder's standard). */
let sourceEncodedDriver = ''
/** `sourceInput` on each board standard's raster or sample grid, by video driver name (until the source changes). */
const boardSources = new Map<string, SourceInput>()
/** The page's source encoder's last frame (its driver and colour mode may not be the current ones). */
let encodedFrame: EncodedFrame | null = null
let uiFps = 25
/** Snapshots carry the boards' CPU state (registers, ports, timers). */
let withStatus = false
let droppedFrames = 0
let droppedCycles = 0
let running: RunState = {}
/** Shared source time axis (the cable), in driver cycles. */
let sourceTime = 0
const steps = new Map<number, StepState>()
let nextStep = 0
/** Last step every board has finished, and its source time. */
let lastCompleted = -1
let completedUntil = 0
/** Board parts of the snapshot being collected (null when none is requested). */
let snapshotParts: Map<string, BoardSnapshot> | null = null
/** A forced snapshot was asked for while one was being collected. */
let snapshotAgain = false
/** Backpressure: a snapshot is in flight until the UI acknowledges it was drawn. */
let awaitingAck = false
let firmwareWindowStart = performance.now()
let firmwareWindowCycles = 0
/** Render workers of the TV screens, fed directly (not through the UI thread). */
const renderers = new Map<string, MessagePort>()
/** New chain waiting for the steps in flight to finish (their boards still use the old chain). */
let pendingRewire: RuntimeProgram[] | null = null
/** Virtual joystick controls held down: new boards get them at once. */
let controls = 0

const post = (id: string, message: BoardRequest, transfer: Transferable[] = []) => workers?.get(id)?.postMessage(message, transfer)
/** A copy of the boards' source for one board worker, and its buffers to transfer. */
const sourceBuffers = (program: RuntimeProgram): [SourceBuffers, ArrayBuffer[]] => {
  const input = boardSource(program.videoDriver || driverName)
  const pixels = input.pixels?.slice().buffer ?? null
  const encoded = input.encoded?.slice().buffer ?? null
  return [{ pixels, encoded }, [pixels, encoded].filter((buffer): buffer is ArrayBuffer => buffer !== null)]
}

/** The source as a board of standard `name` takes it (`sourceOn`: the raster, on the lab's raster, rescaled; the
 *  encoded frame resampled when the page encoder makes another standard: a board gets the signal as it is). */
function boardSource(name: string): SourceInput {
  let input = boardSources.get(name)
  if (!input) {
    input = sourceOn(sourceInput, sourceInput.encoded ? videoDriverFor(sourceEncodedDriver) : driver, videoDriverFor(name))
    boardSources.set(name, input)
  }
  return input
}

/** Give every board `input` (of standard `encodedDriver` when encoded) as its source; paused boards get a snapshot so
 *  the screens show it. */
const setBoardSource = (input: SourceInput, encodedDriver = '') => {
  sourceInput = input
  sourceEncodedDriver = encodedDriver
  boardSources.clear()
  for (const program of programs) {
    const [buffers, transfer] = sourceBuffers(program)
    post(program.id, { type: 'source', ...buffers }, transfer)
  }
  // The loop sends no snapshots while every board is paused: send one so the screens show the new source.
  if (!anyRunning()) requestSnapshot(true)
}

/** The boards' source from the current frame and signal: the raster, or the encoder's frame of this signal (each
 *  board takes it on its own standard, `boardSource`); until it comes, the boards keep theirs. */
const updateSource = () => {
  if (sourceSignal === 'model') setBoardSource({ pixels: sourcePixels, encoded: null })
  else if (encodedFrame?.colorMode === sourceSignal) setBoardSource({ pixels: null, encoded: new Float32Array(encodedFrame.frame) }, encodedFrame.driver)
}

const anyRunning = () => programs.some((program) => running[program.id])
const maxInFlight = () => STEP_SLACK + Math.max(0, ...programs.map((program) => program.chain.length))

/** Ask every board for its state at the last completed step; the snapshot is posted when all parts arrived. */
const requestSnapshot = (force = false) => {
  if (!workers) return
  if (snapshotParts) {
    snapshotAgain ||= force
    return
  }
  if (awaitingAck && !force) return
  snapshotParts = new Map()
  // A paused board is shown as its latched mux input.
  for (const program of programs) post(program.id, { type: 'snapshot', until: completedUntil, frozen: !running[program.id], status: withStatus })
}

const postSnapshot = (parts: Map<string, BoardSnapshot>) => {
  const now = performance.now()
  const firmwareFps = firmwareWindowCycles / driver.frameCycles / Math.max(0.001, (now - firmwareWindowStart) / 1000)
  firmwareWindowStart = now
  firmwareWindowCycles = 0
  const boards = Object.fromEntries(parts)
  const snapshot: LabSnapshot = { boards, firmwareFps, droppedCycles }

  // Render workers get copies (structured clone); the UI then takes the buffers without a copy.
  const timelines: Record<string, OutputTimeline> = Object.fromEntries([...parts].map(([id, part]) => [id, part.timeline]))
  // Boards of several standards: each one's timelines on the others' time axes too (a screen takes its own standard's).
  const views = [...parts].some(([, part]) => part.views)
    ? Object.fromEntries([...parts].flatMap(([id, part]) => part.views ? [[id, part.views]] : [])) : undefined
  for (const port of renderers.values()) port.postMessage({ type: 'timelines', timelines, ...(views ? { views } : {}) } satisfies RenderTimelinesMessage)
  const transfer = [...parts.values()].flatMap(({ timeline, audio }) => [
    timeline.at.buffer, timeline.codes.buffer, timeline.levels.buffer, ...(audio ? [audio.at.buffer, audio.values.buffer] : []),
  ])
  scope.postMessage({ type: 'snapshot', snapshot, droppedFrames, running }, transfer)
  awaitingAck = true
}

/** Post step `step` to every board whose upstream boards have all finished it. */
const dispatch = (step: number) => {
  const state = steps.get(step)
  if (!state) return
  for (const program of programs) {
    if (state.posted.has(program.id) || !program.chain.every((id) => state.done.has(id))) continue
    // Each board gets its own copy: the same upstream switches may feed several boards.
    const inputs = program.chain.map((id) => {
      const writes = state.writes.get(id) as OutputWrites
      return { cycles: writes.cycles.slice(), codes: writes.codes.slice(), levels: writes.levels.slice() }
    })
    const transfer = inputs.flatMap((writes) => [writes.cycles.buffer, writes.codes.buffer, writes.levels.buffer])
    post(program.id, { type: 'step', step, until: state.until, length: state.length, run: Boolean(running[program.id]), inputs }, transfer)
    state.posted.add(program.id)
  }
}

const onBoardMessage = (id: string, reply: BoardReply) => {
  if (reply.type === 'stepped') {
    const state = steps.get(reply.step)
    if (!state) return
    state.writes.set(id, reply.writes)
    state.done.add(id)
    dispatch(reply.step)
    // Boards finish steps in order, so the last board finishing this one completes every step before it.
    if (state.done.size === programs.length) {
      lastCompleted = reply.step
      completedUntil = state.until
      steps.delete(reply.step)
      if (pendingRewire && steps.size === 0) rewire(pendingRewire)
    }
  } else if (reply.type === 'snapshot' && snapshotParts) {
    snapshotParts.set(id, reply.snapshot)
    if (snapshotParts.size < programs.length) return
    const parts = snapshotParts
    snapshotParts = null
    postSnapshot(parts)
    if (snapshotAgain) {
      snapshotAgain = false
      requestSnapshot(true)
    }
  }
}

/** A board downstream of `id` in `all` reads its output switches (otherwise the board collects none). */
const feeds = (all: readonly RuntimeProgram[], id: string) => all.some((program) => program.chain.includes(id))

/** A board worker for `program`, belonging to the current generation. */
const createBoardWorker = (program: RuntimeProgram, all: readonly RuntimeProgram[]): Worker => {
  const current = generation
  const worker = new Worker(new URL('./boardWorker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = ({ data }: MessageEvent<BoardReply>) => { if (current === generation) onBoardMessage(program.id, data) }
  // A board that fails (e.g. a board.json naming an unknown board driver) stops the lab with its message.
  worker.onerror = (event) => {
    event.preventDefault()
    if (current === generation) scope.postMessage({ type: 'error', message: `${program.id}: ${event.message || 'board worker failure'}` } satisfies LabReply)
  }
  const [source, transfer] = sourceBuffers(program)
  worker.postMessage({ type: 'start', config: { ...program, feeds: feeds(all, program.id) }, driver: driverName, source } satisfies BoardRequest, transfer)
  if (controls) worker.postMessage({ type: 'controls', controls } satisfies BoardRequest)
  return worker
}

const startRuntime = () => {
  ++generation
  workers = new Map(programs.map((program) => [program.id, createBoardWorker(program, programs)]))
  sourceTime = 0
  steps.clear()
  nextStep = 0
  lastCompleted = -1
  completedUntil = 0
  snapshotParts = null
  snapshotAgain = false
}

/**
 * Switch to the chain `next` between two steps (none in flight): boards kept get their new input stages and run on,
 * new boards start (a new board skips the time before it, as a paused one does), removed ones stop.
 */
const rewire = (next: RuntimeProgram[]) => {
  pendingRewire = null
  const wasRunning = anyRunning()
  if (workers) {
    const kept = new Map<string, Worker>()
    for (const program of next) {
      const worker = workers.get(program.id)
      if (worker) worker.postMessage({ type: 'rewire', inputStages: program.inputStages, feeds: feeds(next, program.id) } satisfies BoardRequest)
      kept.set(program.id, worker ?? createBoardWorker(program, next))
    }
    for (const [id, worker] of workers) {
      if (kept.has(id)) continue
      worker.terminate()
      renderers.get(id)?.close()
      renderers.delete(id)
    }
    workers = kept
  }
  programs = next
  running = Object.fromEntries(next.map((program) => [program.id, running[program.id] ?? wasRunning]))
  snapshotParts = null
  snapshotAgain = false
  requestSnapshot(true)
}

/** Advance the source time by `length` cycles: boards fed by the source start at once, the others in turn. */
const step = (length: number) => {
  firmwareWindowCycles += length
  sourceTime += length
  const index = nextStep++
  steps.set(index, { until: sourceTime, length, writes: new Map(), posted: new Set(), done: new Set() })
  dispatch(index)
}

const ensureLoop = () => {
  if (timer !== undefined) return
  let previous = performance.now()
  let cpuAccumulator = 0
  let lastUiSnapshot = 0

  timer = self.setInterval(() => {
    if (!workers) return
    const now = performance.now()
    const elapsed = Math.min(MAX_LOOP_ELAPSED_MS, now - previous)
    previous = now
    if (!anyRunning()) {
      cpuAccumulator = 0
      return
    }

    cpuAccumulator += elapsed * (driver.cyclesPerSecond / 1000)
    // Behind real time by more than a frame: skip the excess instead of carrying it over,
    // otherwise every later tick runs a full frame and the loop never catches up.
    if (cpuAccumulator > driver.frameCycles) {
      droppedCycles += Math.floor(cpuAccumulator - driver.frameCycles)
      cpuAccumulator = driver.frameCycles
    }
    const cpuCycles = Math.floor(cpuAccumulator)
    // Boards still have steps queued: wait for them instead of running further ahead (and before a rewiring).
    if (cpuCycles > 0 && !pendingRewire && nextStep - lastCompleted - 1 < maxInFlight()) {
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

const reset = () => {
  if (timer !== undefined) clearInterval(timer)
  timer = undefined
  for (const worker of workers?.values() ?? []) worker.terminate()
  workers = null
  generation++
  running = {}
  pendingRewire = null
  awaitingAck = false
  snapshotParts = null
  snapshotAgain = false
  droppedFrames = 0
  droppedCycles = 0
}

scope.onmessage = ({ data: message }) => {
  switch (message.type) {
    case 'configure':
      reset()
      driverName = message.driver
      driver = videoDriverFor(driverName)
      programs = message.programs
      // The source is taken again for the boards' standards.
      boardSources.clear()
      if (sourceSignal !== 'model') {
        sourceInput = NO_SOURCE
        updateSource()
      }
      break
    // rewire: at once between steps, else once the steps in flight are done (no new step starts meanwhile).
    case 'rewire':
      if (steps.size === 0) rewire(message.programs)
      else pendingRewire = message.programs
      break
    // eeprom: write into the running board (seen on its next EEPROM read) and keep it for later starts.
    case 'eeprom':
      programs = programs.map((program) => program.id === message.id ? { ...program, eeprom: message.eeprom } : program)
      post(message.id, { type: 'eeprom', eeprom: message.eeprom })
      requestSnapshot(true)
      break
    // firmware: reprogram flash of the running board and reset it (its EEPROM is kept).
    case 'firmware':
      programs = programs.map((program) => program.id === message.id ? { ...program, hex: message.hex } : program)
      post(message.id, { type: 'firmware', hex: message.hex })
      requestSnapshot(true)
      break
    // renderer: replaces the previous port of that screen and gets the current frame.
    case 'renderer':
      renderers.get(message.screen)?.close()
      renderers.set(message.screen, message.port)
      requestSnapshot(true)
      break
    // source: the raster goes to the boards at once (signal model); an encoded source changes with the encoder's frames.
    case 'source': {
      const signalChanged = message.signal !== sourceSignal
      sourceSignal = message.signal
      // A raster not on the lab's (the frame last sampled for another standard's encoder, sent as the signal model is
      // picked): the boards keep their source until the source is sampled on the lab's raster.
      if (message.pixels && message.pixels.byteLength !== driver.rasterWidth * driver.rasterHeight * 4) break
      sourcePixels = message.pixels ? new Uint8ClampedArray(message.pixels) : null
      if (sourceSignal === 'model' || signalChanged) updateSource()
      break
    }
    case 'encoder':
      message.port.onmessage = ({ data }: MessageEvent<EncodedFrame>) => {
        encodedFrame = data
        if (sourceSignal !== 'model') updateSource()
      }
      break
    case 'fps':
      uiFps = message.fps
      break
    case 'details':
      withStatus = message.status
      if (withStatus) requestSnapshot(true)
      break
    case 'controls':
      controls = message.controls
      for (const program of programs) post(program.id, { type: 'controls', controls })
      break
    case 'ack':
      awaitingAck = false
      break
    case 'start':
    case 'stop': {
      const ids = message.id ? [message.id] : programs.map((program) => program.id)
      if (message.type === 'start' && !workers) startRuntime()
      running = { ...running, ...Object.fromEntries(ids.map((id) => [id, message.type === 'start'])) }
      if (message.type === 'start') ensureLoop()
      requestSnapshot(true)
      break
    }
    case 'reset':
      reset()
      break
  }
}
