import { createBoard, type Board, type BoardSnapshot, type MuxWrites } from './avrRuntime'

/**
 * Decoder board in its own worker, started by the firmware worker (signalWorker.ts), which runs the encoder.
 * Each `step` brings the encoder PORTD writes of that span (the decoder's X1 pin 20 input) and the source
 * time to run to, so the decoder runs one step behind the encoder, in parallel with it.
 */

type WorkerScope = {
  onmessage: ((event: MessageEvent<DecoderRequest>) => void) | null
  postMessage: (message: DecoderReply, transfer?: Transferable[]) => void
}

/** Firmware worker → decoder worker. */
export type DecoderRequest =
  | { type: 'start'; hex: string; eeprom: number[]; pixels?: ArrayBuffer }
  | { type: 'source'; pixels: ArrayBuffer }
  | { type: 'eeprom'; eeprom: number[] }
  | { type: 'firmware'; hex: string }
  /** Feed `writes`, then run to source time `until` (if `run`); `length` = cycles of this step. */
  | { type: 'step'; until: number; length: number; run: boolean; writes: MuxWrites }
  | { type: 'snapshot'; frozen: boolean }

/** Decoder worker → firmware worker. `until`: source time of the last step processed. */
export type DecoderReply =
  | { type: 'stepped' }
  | { type: 'snapshot'; until: number; snapshot: BoardSnapshot }

const scope = globalThis as unknown as WorkerScope
let board: Board | null = null
let until = 0

scope.onmessage = ({ data: message }) => {
  if (message.type === 'start') {
    board = createBoard('decoder', message.hex, new Uint8Array(message.eeprom))
    if (message.pixels) board.setSource(new Uint8ClampedArray(message.pixels))
    until = 0
    return
  }
  if (!board) return
  if (message.type === 'source') board.setSource(new Uint8ClampedArray(message.pixels))
  else if (message.type === 'eeprom') board.setEeprom(new Uint8Array(message.eeprom))
  else if (message.type === 'firmware') board.loadFirmware(message.hex)
  else if (message.type === 'step') {
    board.feedInput(message.writes)
    if (message.run) board.run(message.until, message.length)
    board.trim()
    until = message.until
    scope.postMessage({ type: 'stepped' })
  } else if (message.type === 'snapshot') {
    const snapshot = board.snapshot(undefined, message.frozen)
    scope.postMessage({ type: 'snapshot', until, snapshot }, [snapshot.timeline.at.buffer, snapshot.timeline.codes.buffer])
  }
}
