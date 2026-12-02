/**
 * A capacitor charged through a resistor towards a target that moves linearly (target + slope · t), integrated
 * exactly over a segment: the voltage at its end (`value`) and its mean over the segment (`mean`). Used by the
 * audio drivers between control changes. State in fields (closures over `let` numbers are slower in the hot loop).
 */
export class RcCharge {
  /** Capacitor voltage. */
  value = 0
  /** Mean voltage over the last `charge`. */
  mean = 0
  /** The last segment length and time constant, with their decay (most segments are whole steps). */
  private lastDt = 0
  private lastTau = 0
  private decay = 1
  private meanDecay = 0

  /** Charge for `dt` seconds through a time constant `tau` towards target + slope · t. */
  charge(target: number, slope: number, dt: number, tau: number) {
    if (dt !== this.lastDt || tau !== this.lastTau) {
      this.lastDt = dt
      this.lastTau = tau
      this.decay = Math.exp(-dt / tau)
      this.meanDecay = (tau * (1 - this.decay)) / dt
    }
    const offset = this.value - target + slope * tau
    this.mean = target + (slope * dt) / 2 - slope * tau + offset * this.meanDecay
    this.value = target + slope * dt - slope * tau + offset * this.decay
  }
}
