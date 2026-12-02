import type { AudioDriver, AudioProcessor } from './audioDriver'

/**
 * Spectral (frequency) inversion around the line frequency, as on the CV11, V5 and V6: the audio is switched
 * between its normal and inverted (LM358) copy every half line, i.e. multiplied by ±1 at the line rate, then
 * low-pass filtered. The same switching descrambles.
 *
 * Controls (board.json signals; a board wires some of them):
 * - V5 / V6: `audioInvert` (SOM_INV, 4053 X: 1 = inverted copy), `audioDirect` (SOM_DIR, 4053 Y / Z: 0 = the
 *   direct SCART audio, 1 = the switched and filtered path; R45 pulls it down on the V5, up on the V6).
 * - CV11: `audioNormal` (SOMN) / `audioInverted` (SOMI) close the normal / inverted path for a short pulse
 *   (sample and hold on the filter), `audioVolume` (VOL) passes the audio unprocessed.
 * Polarities not read from a schematic are emulator choices.
 */

const AUDIO_INVERT = 1 << 0
const AUDIO_DIRECT = 1 << 1
const AUDIO_NORMAL = 1 << 2
const AUDIO_INVERTED = 1 << 3
const AUDIO_VOLUME = 1 << 4
/** RC low-pass after the switch (V5 / V6 R / C before IC6B), emulator value. */
const LOW_PASS_HZ = 12_000

function createProcessor(sampleRate: number): AudioProcessor {
  const alpha = 1 - Math.exp((-2 * Math.PI * LOW_PASS_HZ) / sampleRate)
  let filtered = 0
  let held = 0
  /** CV11: the board samples through SOMN / SOMI pulses; once one was seen, open switches hold the last sample. */
  let sampleAndHold = false
  return {
    process(input, output, controls) {
      for (let index = 0; index < input.length; index++) {
        const bits = controls[index]
        const sample = input[index]
        if (bits & AUDIO_VOLUME) {
          output[index] = sample
          continue
        }
        // CV11: a closed path samples the normal or inverted copy, the filter capacitor holds it in between.
        if (bits & AUDIO_NORMAL) held = sample
        else if (bits & AUDIO_INVERTED) held = -sample
        else if (!sampleAndHold && !(bits & (AUDIO_DIRECT | AUDIO_INVERT))) held = sample
        if (bits & (AUDIO_NORMAL | AUDIO_INVERTED)) sampleAndHold = true
        // V5 / V6: SOM_INV picks the copy, SOM_DIR the direct or the switched path.
        const switched = sampleAndHold ? held : bits & AUDIO_INVERT ? -sample : sample
        filtered += alpha * (switched - filtered)
        output[index] = bits & AUDIO_DIRECT || sampleAndHold ? filtered : sample
      }
    },
  }
}

export const spectralInversionDriver: AudioDriver = {
  name: 'spectralInversion',
  description: 'Audio spectrum inverted around the line frequency (±1 switching every half line, then low-pass)',
  controls: ['audioInvert', 'audioDirect', 'audioNormal', 'audioInverted', 'audioVolume'],
  signals: {
    audioInvert: { role: 'audio control', note: 'SOM_INV: 1 = inverted audio copy' },
    audioDirect: { role: 'audio control', note: 'SOM_DIR: 0 = direct audio, 1 = switched and filtered path' },
    audioNormal: { role: 'audio control', note: 'SOMN: closes the normal audio path' },
    audioInverted: { role: 'audio control', note: 'SOMI: closes the inverted audio path' },
    audioVolume: { role: 'audio control', note: 'VOL: audio passed unprocessed' },
  },
  createProcessor,
}
