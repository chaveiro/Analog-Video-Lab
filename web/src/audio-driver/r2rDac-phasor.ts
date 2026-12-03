import type { AudioDriver, AudioProcessor } from './audioDriver'
import { RcCharge } from './rcCharge'

/**
 * Phasor board sound (hardware/phasor): the firmware synthesises the music and writes one 6-bit sample per line
 * (15.625 kHz) to PORTC, an R-2R ladder (2K / 1K, PC5 the MSB) whose output goes through 10 µF to the sound RCA.
 * A generator: the board has no audio input, so the stage ignores the audio it is given. The ladder gives
 * VCC · n / 64; the 10 µF into an assumed 10K line input (plus the ladder's 1K) is a 1.4 Hz high-pass that takes
 * the DC away. The DAC's full range is the lab's digital full scale (±1); the TV's audio filtering is not modelled.
 */

const BITS = 6
const VCC = 5
/** 10 µF · (1K ladder + 10K assumed line input). */
const COUPLING_RC_S = 10e-6 * 11e3
/** Volts of DAC swing per unit of output (the full range = ±1). */
const FULL_SCALE_VOLTS = VCC / 2

class R2rDacProcessor implements AudioProcessor {
  /** The coupling capacitor's voltage: the DC it blocks. */
  private readonly coupling = new RcCharge()

  step(_from: Float64Array, _to: Float64Array, duration: number, ends: Float64Array, bits: Uint8Array, count: number, out: Float64Array) {
    const { coupling } = this
    let start = 0
    let sum = 0
    let end = 0
    for (let segment = 0; segment < count; segment++) {
      const dt = (ends[segment] - start) * duration
      start = ends[segment]
      if (dt <= 0) continue
      const volts = (VCC * (bits[segment] & ((1 << BITS) - 1))) / (1 << BITS)
      coupling.charge(volts, 0, dt, COUPLING_RC_S)
      sum += (volts - coupling.mean) * dt
      end = volts - coupling.value
    }
    out[0] = out[1] = end / FULL_SCALE_VOLTS
    out[2] = out[3] = sum / duration / FULL_SCALE_VOLTS
  }
}

export const r2rDacPhasorDriver: AudioDriver = {
  name: 'r2rDac-phasor',
  description: 'Phasor: a 6-bit R-2R DAC on PC0-PC5 through 10 µF (the board makes its own sound; no audio input)',
  controls: Array.from({ length: BITS }, (_, bit) => `audioDac${bit}`),
  signals: Object.fromEntries(Array.from({ length: BITS }, (_, bit) => [`audioDac${bit}`, { role: 'audio DAC', note: `sound DAC bit ${bit} (R-2R ladder${bit === BITS - 1 ? ', MSB' : bit === 0 ? ', LSB' : ''})` }])),
  generator: true,
  createProcessor: () => new R2rDacProcessor(),
}
