import type { PlannedVideoDriver } from '../videoDriver'

/**
 * NTSC-M (525 lines, 59.94 fields/s, 3.58 MHz subcarrier, 7.5 IRE setup): planned, not implemented yet. It will be a
 * composite standard (`ntscStandard.ts`, a `CompositeStandard` like `pal/palStandard.ts`) built by
 * `createCompositeDriver`, on its own source time base (4 × its subcarrier, 14.318 MHz: 910 ticks a line), with
 * no alternating V and no delay line.
 */
export const ntscDriver: PlannedVideoDriver = {
  name: 'NTSC',
  description: 'NTSC-M composite, 525 lines, 59.94 fields/s',
}
