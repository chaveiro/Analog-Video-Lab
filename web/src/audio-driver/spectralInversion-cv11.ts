import type { AudioDriver, AudioProcessor } from './audioDriver'
import { RcCharge } from './rcCharge'

/**
 * CV11 audio (hardware/cv11/schematic.png): spectral inversion by sample and hold. IC1A (SOMN) passes the audio,
 * IC1B (SOMI) its copy inverted by IC4B (R40 / R41 47K, gain -1), both into R39 3.3K and the hold capacitor C23
 * 5.6 nF: a closed switch charges C23 (τ = R39 · C23 = 18.5 µs), open switches hold it (IC4A input, R37 22K). The
 * firmware closes SOMI and SOMN on alternate half lines, which multiplies the audio by ±1 at the line rate and
 * mirrors its spectrum around 15.625 kHz; the same switching descrambles. IC4A (non-inverting, R33 4.7K / R34 1K)
 * amplifies C23; VOL closes IC1C, which puts R38 180R across R33 and lowers the gain: with VOL off (coded mode)
 * the gain is 5.7 instead of about 1.3, making up for the short sampling pulses. The board has one (mono) audio
 * input, the left channel here, and the same output on both SCART outputs.
 */

const AUDIO_NORMAL = 1 << 0
const AUDIO_INVERTED = 1 << 1
const AUDIO_VOLUME = 1 << 2
/** R39 3.3K · C23 5.6 nF: the hold capacitor's charge time. */
const HOLD_RC_S = 3.3e3 * 5.6e-9
/** IC4A gain: 1 + R33 / R34, and with VOL on 1 + (R33 ∥ (R38 + 4066 on-resistance, ~150 Ω)) / R34. */
const parallel = (a: number, b: number) => (a * b) / (a + b)
const GAIN_VOL_OFF = 1 + 4.7e3 / 1e3
const GAIN_VOL_ON = 1 + parallel(4.7e3, 180 + 150) / 1e3

class Cv11Processor implements AudioProcessor {
  /** C23. */
  private readonly hold = new RcCharge()

  step(from: Float64Array, to: Float64Array, duration: number, ends: Float64Array, bits: Uint8Array, count: number, out: Float64Array) {
    const { hold } = this
    const slope = (to[0] - from[0]) / duration
    let start = 0
    let sum = 0
    for (let segment = 0; segment < count; segment++) {
      const word = bits[segment]
      const t0 = start * duration
      const dt = (ends[segment] - start) * duration
      start = ends[segment]
      if (dt <= 0) continue
      // A closed switch charges C23 towards its copy (both closed: towards 0, twice as fast); open switches hold it.
      const normal = word & AUDIO_NORMAL
      const inverted = word & AUDIO_INVERTED
      let mean = hold.value
      if (normal || inverted) {
        const sign = (normal ? 1 : 0) - (inverted ? 1 : 0)
        hold.charge(sign * (from[0] + slope * t0), sign * slope, dt, normal && inverted ? HOLD_RC_S / 2 : HOLD_RC_S)
        mean = hold.mean
      }
      const gain = word & AUDIO_VOLUME ? GAIN_VOL_ON : GAIN_VOL_OFF
      sum += gain * mean * dt
      out[0] = out[1] = gain * hold.value
    }
    out[2] = out[3] = sum / duration
  }
}

export const spectralInversionCv11Driver: AudioDriver = {
  name: 'spectralInversion-cv11',
  description: 'CV11: SOMN / SOMI sample the audio or its inverted copy on alternate half lines into a hold capacitor (spectral inversion), VOL sets the output gain',
  controls: ['audioNormal', 'audioInverted', 'audioVolume'],
  signals: {
    audioNormal: { role: 'audio control', note: 'SOMN: closes IC1A, charging the hold capacitor C23 with the audio' },
    audioInverted: { role: 'audio control', note: 'SOMI: closes IC1B, charging C23 with the audio inverted by IC4B' },
    audioVolume: { role: 'audio control', note: 'VOL: lowers the output amplifier gain (5.7 to about 1.3)' },
  },
  createProcessor: () => new Cv11Processor(),
}
