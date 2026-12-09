import { createBoard, type Board, type BoardConfig, type BoardSnapshot, type OutputWrites } from '../emulator/avrBoard'
import type { SourceInput, VideoStandardDriver } from '../drivers/video/videoDriver'
import { videoDriverFor } from '../drivers/video/videoDrivers'
import { sourceOn } from '../drivers/video/foreignSource'

/**
 * The boards of a loaded firmware on one shared source time axis (the cable). A program's video input is the
 * source or another program's output; `chain` lists the programs upstream of it, source side first, so a board
 * receives the mux switches of every board on that path. Programs are given in an order where every program
 * comes after the ones upstream of it.
 */

/** One firmware program to emulate: its board, and the ids of the programs upstream of it. */
export type RuntimeProgram = BoardConfig & { chain: string[] }
/** Run state per program id. */
export type RunState = Record<string, boolean>

/** What the UI receives: every board's part (by program id), the firmware frame rate and dropped cycles. */
export type LabSnapshot = {
  boards: Record<string, BoardSnapshot>
  firmwareFps: number
  droppedCycles: number
}

export type LabRuntime = {
  /** Advance the running boards by `length` source cycles (from `source` when given); a paused board keeps its state
   *  (and mux output). */
  step(length: number, source?: SourceInput, running?: RunState): void
  snapshot(): LabSnapshot
  setEeprom(id: string, eeprom: Uint8Array): void
  loadFirmware(id: string, hex: string): void
  /** Virtual joystick controls held down, for every board's buttons. */
  setControls(controls: number): void
}

/** Every board in one thread (headless runs and tests); the app runs one worker per board (labWorker.ts). */
export function createLabRuntime(programs: readonly RuntimeProgram[], driver: VideoStandardDriver): LabRuntime {
  // A board none reads from collects no output switches.
  const feeds = (id: string) => programs.some((program) => program.chain.includes(id))
  const boards = new Map<string, Board>(programs.map((program) => [program.id, createBoard({ ...program, feeds: feeds(program.id) }, driver)]))
  const board = (id: string) => boards.get(id) as Board
  const allRunning: RunState = Object.fromEntries(programs.map((program) => [program.id, true]))

  let sourceTime = 0
  let windowStart = performance.now()
  let windowCycles = 0
  /** Run state of the last step: a paused board shows its latched mux input. */
  let lastRunning: RunState = allRunning

  return {
    step(length, source, running = allRunning) {
      // The source (on the lab's standard) as each board's standard takes it.
      if (source) for (const program of programs) board(program.id).setSource(sourceOn(source, driver, program.videoDriver ? videoDriverFor(program.videoDriver) : driver))
      lastRunning = running
      if (!programs.some((program) => running[program.id])) return
      windowCycles += length
      sourceTime += length
      const writes = new Map<string, OutputWrites>()
      for (const program of programs) {
        const current = board(program.id)
        program.chain.forEach((upstream, stage) => {
          const input = writes.get(upstream)
          if (input) current.feedInput(stage, input)
        })
        if (running[program.id]) current.run(sourceTime, length)
        writes.set(program.id, current.takeWrites())
      }
      for (const each of boards.values()) each.trim()
    },
    snapshot() {
      const now = performance.now()
      const firmwareFps = windowCycles / driver.frameCycles / Math.max(0.001, (now - windowStart) / 1000)
      windowStart = now
      windowCycles = 0
      const parts = Object.fromEntries(programs.map((program) => [program.id, board(program.id).snapshot(undefined, !lastRunning[program.id])]))
      return { boards: parts, firmwareFps, droppedCycles: 0 }
    },
    setEeprom(id, eeprom) { boards.get(id)?.setEeprom(eeprom) },
    loadFirmware(id, hex) { boards.get(id)?.loadFirmware(hex) },
    setControls(controls) { for (const each of boards.values()) each.setControls(controls) },
  }
}
