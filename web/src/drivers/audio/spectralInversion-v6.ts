import type { AudioDriver, AudioProcessor } from './audioDriver'
import { RcCharge } from './rcCharge'

/**
 * V5 / V6 audio (hardware/v6/schematic-v6.png): spectral inversion by a selector. SOM_CODIF (AIL+MONO, the left /
 * mono SCART input) and its copy inverted by IC6A go to the 4053 X section; SOM_INV (select A) picks one, so one
 * copy is always connected (no hold). Toggling SOM_INV every half line multiplies the audio by ±1 at the line rate
 * and mirrors its spectrum around 15.625 kHz; the same switching descrambles. The X output goes through R39 3.3K /
 * C23 5.6 nF and IC6B to SOM_OUT. SOM_DIR (4053 Y / Z select B / C) sends the direct SCART audio (AIL / AIR,
 * stereo) or SOM_OUT (mono, on both outputs) out; R45 pulls it down on the V5, up on the V6 (pull resistors are not
 * modelled). The IC6B stage (C20 / C22 network, gain 25 as drawn) is not modelled: only the R39 / C23 low-pass, at
 * unity gain.
 */

const AUDIO_INVERT = 1 << 0
const AUDIO_DIRECT = 1 << 1
/** R39 3.3K · C23 5.6 nF after the 4053 X switch. */
const LOW_PASS_RC_S = 3.3e3 * 5.6e-9

class V6Processor implements AudioProcessor {
  /** C23. */
  private readonly lowPass = new RcCharge()

  step(from: Float64Array, to: Float64Array, duration: number, ends: Float64Array, bits: Uint8Array, count: number, out: Float64Array) {
    const { lowPass } = this
    const slopeLeft = (to[0] - from[0]) / duration
    const slopeRight = (to[1] - from[1]) / duration
    let start = 0
    let sumLeft = 0
    let sumRight = 0
    for (let segment = 0; segment < count; segment++) {
      const word = bits[segment]
      const t0 = start * duration
      const dt = (ends[segment] - start) * duration
      start = ends[segment]
      if (dt <= 0) continue
      // SOM_INV picks the copy of the left (mono) input into the low-pass.
      const left = from[0] + slopeLeft * t0
      const sign = word & AUDIO_INVERT ? -1 : 1
      lowPass.charge(sign * left, sign * slopeLeft, dt, LOW_PASS_RC_S)
      if (word & AUDIO_DIRECT) {
        // SOM_OUT (mono) on both outputs.
        sumLeft += lowPass.mean * dt
        sumRight += lowPass.mean * dt
        out[0] = out[1] = lowPass.value
      } else {
        // The direct SCART audio (stereo).
        const right = from[1] + slopeRight * t0
        sumLeft += (left + (slopeLeft * dt) / 2) * dt
        sumRight += (right + (slopeRight * dt) / 2) * dt
        out[0] = left + slopeLeft * dt
        out[1] = right + slopeRight * dt
      }
    }
    out[2] = sumLeft / duration
    out[3] = sumRight / duration
  }
}

export const spectralInversionV6Driver: AudioDriver = {
  name: 'spectralInversion-v6',
  description: 'V5 / V6: SOM_INV selects the audio or its inverted copy into an RC low-pass (spectral inversion when toggled every half line), SOM_DIR sends the direct or the processed audio out',
  controls: ['audioInvert', 'audioDirect'],
  signals: {
    audioInvert: { role: 'audio control', note: 'SOM_INV: 4053 X select, 1 = the inverted copy (IC6A) into the low-pass' },
    audioDirect: { role: 'audio control', note: 'SOM_DIR: 0 = direct audio (stereo), 1 = the processed path (mono, from the left input) on both outputs' },
  },
  createProcessor: () => new V6Processor(),
}
