import type { AudioDriver, AudioProcessor } from './audioDriver'

/**
 * Spectral (frequency) inversion around the line frequency, as on the CV11, V5 and V6: the audio is switched
 * between its normal and inverted (LM358) copy every half line, i.e. multiplied by ±1 at the line rate, then
 * low-pass filtered. The same switching descrambles.
 *
 * Controls (board.json signals; a board wires some of them):
 * - V5 / V6 (hardware/v6/schematic-v6.png): `audioInvert` (SOM_INV, 4053 X: 0 = SOM_CODIF, the left / mono input;
 *   1 = its copy inverted by IC6A), then R39 3.3K / C23 5.6 nF and IC6B to SOM_OUT; `audioDirect` (SOM_DIR, 4053 Y /
 *   Z: 0 = the direct SCART audio, stereo; 1 = SOM_OUT on both outputs; R45 pulls it down on the V5, up on the V6).
 *   The IC6B stage (C20 / C22 network, gain 25) is not modelled: only the R39 / C23 low-pass, at unity gain.
 * - CV11 (hardware/cv11/schematic.png): IC1A (SOMN) passes the audio, IC1B (SOMI) its copy inverted by IC4B
 *   (R40 / R41 47K, gain -1), both into R39 3.3K and the hold capacitor C23 5.6 nF: a closed switch charges C23
 *   (τ = R39 · C23 = 18.5 µs), open switches hold it (IC4A input, R37 22K). IC4A (non-inverting, R33 4.7K / R34
 *   1K) amplifies it; VOL closes IC1C, which puts R38 180R across R33 and lowers the gain: with VOL off (coded mode)
 *   the gain is 5.7 instead of about 1.3, making up for the short sampling pulses.
 * Polarities not read from a schematic are emulator choices.
 */

const AUDIO_INVERT = 1 << 0
const AUDIO_DIRECT = 1 << 1
const AUDIO_NORMAL = 1 << 2
const AUDIO_INVERTED = 1 << 3
const AUDIO_VOLUME = 1 << 4
/** R39 3.3K · C23 5.6 nF: the CV11 hold capacitor's charge time; the V5 / V6 have the same parts after the switch. */
const SWITCH_RC_S = 3.3e3 * 5.6e-9
/** CV11 IC4A gain: 1 + R33 / R34, and with VOL on 1 + (R33 ∥ (R38 + 4066 on-resistance, ~150 Ω)) / R34. */
const parallel = (a: number, b: number) => (a * b) / (a + b)
const GAIN_VOL_OFF = 1 + 4.7e3 / 1e3
const GAIN_VOL_ON = 1 + parallel(4.7e3, 180 + 150) / 1e3

function createProcessor(sampleRate: number): AudioProcessor {
  const charge = 1 - Math.exp(-1 / (sampleRate * SWITCH_RC_S))
  let filtered = 0
  /** CV11: once SOMN, SOMI or VOL was seen, the audio always goes through the hold capacitor. */
  let sampleAndHold = false
  return {
    process(left, right, outLeft, outRight, controls) {
      let direct = false
      for (let index = 0; index < left.length; index++) {
        const bits = controls[index]
        // The processed path takes the left (mono) input: V5 / V6 SOM_CODIF = AIL+MONO; the CV11's one audio input.
        const sample = left[index]
        if (bits & (AUDIO_NORMAL | AUDIO_INVERTED | AUDIO_VOLUME)) sampleAndHold = true
        if (sampleAndHold) {
          // CV11: a closed switch charges C23 towards its copy, open switches hold it; IC4A amplifies it.
          if (bits & AUDIO_NORMAL) filtered += charge * (sample - filtered)
          if (bits & AUDIO_INVERTED) filtered += charge * (-sample - filtered)
          outLeft[index] = outRight[index] = filtered * (bits & AUDIO_VOLUME ? GAIN_VOL_ON : GAIN_VOL_OFF)
          continue
        }
        // V5 / V6: SOM_INV picks the copy; SOM_DIR sends the processed (mono) audio to both outputs, or the direct
        // SCART audio (stereo).
        filtered += charge * ((bits & AUDIO_INVERT ? -sample : sample) - filtered)
        if (bits & AUDIO_DIRECT) {
          outLeft[index] = outRight[index] = filtered
        } else {
          outLeft[index] = sample
          outRight[index] = right[index]
          direct = true
        }
      }
      return direct
    },
  }
}

export const spectralInversionDriver: AudioDriver = {
  name: 'spectralInversion',
  description: 'Audio spectrum inverted around the line frequency (±1 switching every half line, then low-pass)',
  controls: ['audioInvert', 'audioDirect', 'audioNormal', 'audioInverted', 'audioVolume'],
  signals: {
    audioInvert: { role: 'audio control', note: 'SOM_INV: 1 = inverted audio copy' },
    audioDirect: { role: 'audio control', note: 'SOM_DIR: 0 = direct audio (stereo), 1 = the processed path (mono, from the left input) on both outputs' },
    audioNormal: { role: 'audio control', note: 'SOMN: normal audio path' },
    audioInverted: { role: 'audio control', note: 'SOMI: inverted audio path' },
    audioVolume: { role: 'audio control', note: 'VOL: lowers the output amplifier gain (5.7 to about 1.3)' },
  },
  createProcessor,
}
