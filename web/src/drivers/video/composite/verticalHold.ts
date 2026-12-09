import { clamp } from '../../../core/math'

/** Vertical hold lost: the picture rolls at a random speed in this range (raw rows per second). */
const ROLL_SPEED_ROWS_PER_S = [500, 3000] as const

/**
 * The TV's free-running vertical oscillator, per screen: without vertical hold the picture rolls through the frame's
 * `rows` at a random, slowly wandering speed; with it the picture stands still. Shared by both receivers.
 */
export function createVerticalHold(rows: number) {
  const holds = new Map<string, { roll: number; speed: number; time: number }>()

  /** Rows the picture is rolled by on screen `key`: 0 while locked, else a drift that keeps rolling. */
  return function verticalRoll(key: string, locked: boolean): number {
    const now = performance.now()
    const hold = holds.get(key) ?? { roll: 0, speed: 0, time: now }
    const seconds = Math.min(0.2, (now - hold.time) / 1000)
    hold.time = now
    if (locked) {
      hold.roll = 0
      hold.speed = 0
    } else {
      const [min, max] = ROLL_SPEED_ROWS_PER_S
      if (hold.speed === 0) hold.speed = (Math.random() < 0.5 ? -1 : 1) * (min + Math.random() * (max - min))
      // The free-running oscillator wanders a little from frame to frame.
      hold.speed = Math.sign(hold.speed) * clamp(Math.abs(hold.speed) * (1 + (Math.random() - 0.5) * 0.1), min, max)
      hold.roll = (((hold.roll + hold.speed * seconds) % rows) + rows) % rows
    }
    holds.set(key, hold)
    return Math.floor(hold.roll)
  }
}
