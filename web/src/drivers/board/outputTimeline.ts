import { MAX_WAVE_SLOTS, OUTPUT, levelPairAt, levelWaveAt, type OutputCode } from './boardOutput'

/**
 * Output timelines: a board's output switches over one frame, as the board runtime snapshots them, and chains of them
 * along a signal path. Typed arrays, built once per snapshot in the firmware worker and passed on without per-event
 * objects.
 */

/**
 * Switches of one board in a frame, sorted by position in the frame (source cycles from the frame start): output
 * code and, for `levelDac` / `levelPair`, its volts (0 otherwise). Boards that generate their own signal add:
 * - `pair`: per switch, for `levelPair`: the second level, the period (source cycles), the fraction of the period at
 *   the first level (`duties`) and the frame position where a period starts (`origins`); zeros otherwise;
 * - `wave`: per switch, for `levelWave`: `MAX_WAVE_SLOTS` levels (the first `slots` used), the period (source cycles)
 *   and the frame position where a period starts; zeros otherwise;
 * - `clock`: the board's CPU clock (source cycles per CPU cycle and the frame position of a cycle start), which a
 *   receiver can sample the signal on;
 * - AVGA timelines use `OUTPUT.avgaRgb` codes: packed RGB24 is in `levels`, and the two low code bits carry raw sync;
 * - `generator`: the output never depends on the board's video input (it makes the whole signal);
 * - `seam`: the frame position where the snapshot ends (the frame is a circular buffer of the last frame of
 *   signal: just before the seam is the newest data, just after it the oldest).
 */
export type OutputTimeline = {
  at: Float64Array
  codes: Uint8Array
  levels: Float32Array
  pair?: { levels: Float32Array; periods: Float64Array; duties: Float32Array; origins: Float64Array }
  wave?: { levels: Float32Array; slots: Uint8Array; periods: Float64Array; origins: Float64Array }
  clock?: { period: number; origin: number }
  generator?: boolean
  seam?: number
}

/**
 * Output timelines along a signal path, source first: `[]` is the source itself, `[a]` the output of board a fed by
 * the source, `[a, b]` the output of board b fed by board a.
 */
export type OutputChain = readonly OutputTimeline[]

export const EMPTY_TIMELINE: OutputTimeline = { at: new Float64Array(0), codes: new Uint8Array(0), levels: new Float32Array(0) }

/** A timeline on another time axis (another standard's source cycles: `scale` of them per cycle of this one), in
 *  place: positions, periods and period starts scaled (`clock` / `seam` are the caller's, on that axis). */
export function scaleTimeline(timeline: OutputTimeline, scale: number): OutputTimeline {
  const scaleAll = (values: Float64Array) => { for (let index = 0; index < values.length; index++) values[index] *= scale }
  scaleAll(timeline.at)
  if (timeline.pair) {
    scaleAll(timeline.pair.periods)
    scaleAll(timeline.pair.origins)
  }
  if (timeline.wave) {
    scaleAll(timeline.wave.periods)
    scaleAll(timeline.wave.origins)
  }
  return timeline
}

/** Index of the last switch at or before frame position `time`; -1 before the first one. */
export function switchIndexAt(at: Float64Array, time: number): number {
  let low = 0
  let high = at.length - 1
  let found = -1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (at[middle] <= time) {
      found = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return found
}

/** Level of `levelPair` / `levelWave` switch `index` at frame position `time` (at or after the switch); other codes:
 *  its level. */
export function pairLevelAt(timeline: OutputTimeline, index: number, time: number): number {
  const wave = timeline.wave
  if (wave && timeline.codes[index] === OUTPUT.levelWave && wave.periods[index] > 0) {
    return levelWaveAt(time, wave.origins[index], wave.periods[index], wave.slots[index], wave.levels, index * MAX_WAVE_SLOTS)
  }
  const pair = timeline.pair
  const period = pair ? pair.periods[index] : 0
  if (!pair || !(period > 0)) return timeline.levels[index]
  return levelPairAt(time, pair.origins[index], period, pair.duties[index], timeline.levels[index], pair.levels[index])
}

/**
 * Output codes and levels of every stage of a chain at frame position `time`, source side first. Before a stage's
 * first switch of the frame it still holds the frame's last one; a stage without switches passes its input (video).
 * A `levelPair` / `levelWave` stage reads as the board DC level it has at that instant (`levelDac`).
 */
export function chainOutputAt(chain: OutputChain, time: number): { codes: OutputCode[]; levels: number[] } {
  const codes: OutputCode[] = []
  const levels: number[] = []
  for (const timeline of chain) {
    const found = switchIndexAt(timeline.at, time)
    const index = found >= 0 ? found : timeline.at.length - 1
    const code = index < 0 ? OUTPUT.video : timeline.codes[index]
    if (code === OUTPUT.levelPair || code === OUTPUT.levelWave) {
      codes.push(OUTPUT.levelDac)
      levels.push(pairLevelAt(timeline, index, time))
    } else {
      codes.push(code)
      levels.push(index < 0 ? 0 : timeline.levels[index])
    }
  }
  return { codes, levels }
}

/** Index of the last stage of a chain that generates its own signal, or -1. */
export function lastGeneratorStage(chain: OutputChain): number {
  for (let stage = chain.length - 1; stage >= 0; stage--) if (chain[stage].generator) return stage
  return -1
}
