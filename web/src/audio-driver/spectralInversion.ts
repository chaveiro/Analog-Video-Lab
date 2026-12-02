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

/** The board's audio path: state in fields (closures over `let` numbers are slower in the hot loop). */
class SpectralInversionProcessor implements AudioProcessor {
  /** C23's voltage: the CV11 hold capacitor, or the V5 / V6 low-pass. */
  private held = 0
  /** CV11: once SOMN, SOMI or VOL was seen, the audio always goes through the hold capacitor. */
  private sampleAndHold = false
  /** Mean of C23 over the last `charge`. */
  private chargedMean = 0
  /** The last segment length and time constant, with their decay (most segments are whole steps). */
  private lastDt = 0
  private lastTau = 0
  private decay = 1
  private meanDecay = 0

  /** C23 charging through R39 for `dt` towards target + slope · t (exact). */
  private charge(target: number, slope: number, dt: number, tau: number) {
    if (dt !== this.lastDt || tau !== this.lastTau) {
      this.lastDt = dt
      this.lastTau = tau
      this.decay = Math.exp(-dt / tau)
      this.meanDecay = (tau * (1 - this.decay)) / dt
    }
    const offset = this.held - target + slope * tau
    this.chargedMean = target + (slope * dt) / 2 - slope * tau + offset * this.meanDecay
    this.held = target + slope * dt - slope * tau + offset * this.decay
  }

  step(from: Float64Array, to: Float64Array, duration: number, ends: Float64Array, bits: Uint8Array, count: number, out: Float64Array) {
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
      if (word & (AUDIO_NORMAL | AUDIO_INVERTED | AUDIO_VOLUME)) this.sampleAndHold = true
      if (dt <= 0) continue
      // The processed path takes the left (mono) input: V5 / V6 SOM_CODIF = AIL+MONO; the CV11's one audio input.
      const left = from[0] + slopeLeft * t0
      if (this.sampleAndHold) {
        // CV11: a closed switch charges C23 towards its copy (both closed: towards 0, twice as fast), open switches
        // hold it; IC4A amplifies it.
        const normal = word & AUDIO_NORMAL
        const inverted = word & AUDIO_INVERTED
        let mean = this.held
        if (normal || inverted) {
          const sign = (normal ? 1 : 0) - (inverted ? 1 : 0)
          this.charge(sign * left, sign * slopeLeft, dt, normal && inverted ? SWITCH_RC_S / 2 : SWITCH_RC_S)
          mean = this.chargedMean
        }
        const gain = word & AUDIO_VOLUME ? GAIN_VOL_ON : GAIN_VOL_OFF
        sumLeft += gain * mean * dt
        sumRight += gain * mean * dt
        out[0] = out[1] = gain * this.held
        continue
      }
      // V5 / V6: SOM_INV picks the copy into the low-pass; SOM_DIR sends it (mono) to both outputs, or the direct
      // SCART audio (stereo).
      const sign = word & AUDIO_INVERT ? -1 : 1
      this.charge(sign * left, sign * slopeLeft, dt, SWITCH_RC_S)
      if (word & AUDIO_DIRECT) {
        sumLeft += this.chargedMean * dt
        sumRight += this.chargedMean * dt
        out[0] = out[1] = this.held
      } else {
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

const createProcessor = (): AudioProcessor => new SpectralInversionProcessor()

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
