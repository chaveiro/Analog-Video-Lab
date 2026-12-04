/** Shared by the audio chain worklet (audioWorklet.ts) and the UI that drives it (lab/useLabAudio.ts). */

export const AUDIO_CHAIN_PROCESSOR = 'lab-audio-chain'

/** Frames of audio controls a board snapshot carries (the last one for the looped stages; a sound generator's
 *  stream needs the controls since the snapshot before, which may be more than a frame of emulated time ago). */
export const AUDIO_HISTORY_FRAMES = 3

/** One program on the path: its id and audio driver (`none`: the audio passes unchanged). */
export type AudioChainStage = { id: string; driver: string }

export type AudioChainOptions = { stages: AudioChainStage[]; cyclesPerSecond: number; frameCycles: number }

/**
 * State of one stage:
 * - `off`: the program is not running: the chain is silent;
 * - `through`: its input unchanged (a running board without audio controls);
 * - `controls`: the board's audio controls over the `AUDIO_HISTORY_FRAMES` frames ending at source cycle `time`
 *   (the first change may be older: the control in force at the start).
 */
export type AudioStageState =
  | { type: 'off' }
  | { type: 'through' }
  | { type: 'controls'; time: number; at: Float64Array; values: Uint8Array }

/** Message to a chain node: the new state of stage `stage` (index in `stages`), or whether the chain runs at all
 *  (`active` false: nobody hears it or shows it on the scope; it outputs silence and processes nothing). */
export type AudioChainMessage = (AudioStageState & { stage: number }) | { type: 'active'; on: boolean }
