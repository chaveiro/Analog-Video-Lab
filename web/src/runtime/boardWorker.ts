import { createBoard, type Board, type BoardConfig, type BoardSnapshot, type OutputWrites } from '../emulator/avrBoard'
import { videoDriverFor } from '../drivers/video/videoDrivers'
import type { SourceInput } from '../drivers/video/videoDriver'

/**
 * One board (one firmware program) in its own worker, driven by the firmware worker (labWorker.ts). Each `step`
 * brings the mux switches of the boards upstream for that span (its video input) and the source time to run to,
 * so the boards of a chain run in parallel, each a step behind the one feeding it.
 */

type WorkerScope = {
  onmessage: ((event: MessageEvent<BoardRequest>) => void) | null
  postMessage: (message: BoardReply, transfer?: Transferable[]) => void
}

/** A `SourceInput` as transferable buffers: the RGBA raster or the encoded frame (Float32Array samples). */
export type SourceBuffers = { pixels: ArrayBuffer | null; encoded: ArrayBuffer | null }

/** Firmware worker → board worker. */
export type BoardRequest =
  | { type: 'start'; config: BoardConfig; driver: string; source: SourceBuffers }
  | ({ type: 'source' } & SourceBuffers)
  | { type: 'eeprom'; eeprom: number[] }
  | { type: 'firmware'; hex: string }
  /** Virtual joystick controls held down (the board's keymap buttons). */
  | { type: 'controls'; controls: number }
  /** Rewired into another chain: `inputStages` boards upstream now; the board runs on with its state. */
  | { type: 'rewire'; inputStages: number; feeds: boolean }
  /** Feed `inputs` (one per upstream stage), then run to source time `until` (if `run`); `length` = cycles of this step. */
  | { type: 'step'; step: number; until: number; length: number; run: boolean; inputs: OutputWrites[] }
  /** State at the end of the step that reached `until`. */
  | { type: 'snapshot'; until: number; frozen: boolean; status: boolean }

/** Board worker → firmware worker. */
export type BoardReply =
  | { type: 'stepped'; step: number; writes: OutputWrites }
  | { type: 'snapshot'; snapshot: BoardSnapshot }

/** Board times after recent steps, by `until`, to snapshot every board at the same step. */
const STEP_TIMES_KEPT = 16

const scope = globalThis as unknown as WorkerScope
let board: Board | null = null
const stepTimes = new Map<number, number>()
const sourceInput = ({ pixels, encoded }: SourceBuffers): SourceInput => ({
  pixels: pixels && new Uint8ClampedArray(pixels),
  encoded: encoded && new Float32Array(encoded),
})

scope.onmessage = ({ data: message }) => {
  if (message.type === 'start') {
    board = createBoard(message.config, videoDriverFor(message.driver))
    board.setSource(sourceInput(message.source))
    stepTimes.clear()
    return
  }
  if (!board) return
  if (message.type === 'source') board.setSource(sourceInput(message))
  else if (message.type === 'eeprom') board.setEeprom(new Uint8Array(message.eeprom))
  else if (message.type === 'firmware') board.loadFirmware(message.hex)
  else if (message.type === 'controls') board.setControls(message.controls)
  else if (message.type === 'rewire') board.setInputStages(message.inputStages, message.feeds)
  else if (message.type === 'step') {
    message.inputs.forEach((writes, stage) => board?.feedInput(stage, writes))
    if (message.run) board.run(message.until, message.length)
    board.trim()
    stepTimes.set(message.until, board.time())
    if (stepTimes.size > STEP_TIMES_KEPT) stepTimes.delete(stepTimes.keys().next().value as number)
    const writes = board.takeWrites()
    scope.postMessage({ type: 'stepped', step: message.step, writes }, [writes.cycles.buffer, writes.codes.buffer, writes.levels.buffer])
  } else if (message.type === 'snapshot') {
    const snapshot = board.snapshot(stepTimes.get(message.until) ?? board.time(), message.frozen, message.status)
    const { timeline, audio } = snapshot
    const transfer: Transferable[] = [timeline.at.buffer, timeline.codes.buffer, timeline.levels.buffer]
    if (audio) transfer.push(audio.at.buffer, audio.values.buffer)
    scope.postMessage({ type: 'snapshot', snapshot }, transfer)
  }
}
