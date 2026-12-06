import { createCompositeDriver } from '../composite/compositeDriver'
import { NTSC } from './ntscStandard'

/** NTSC video driver: the composite driver on the NTSC-M standard (525 lines, 59.94 fields/s, 3.58 MHz subcarrier,
 *  7.5 IRE set-up), on its own source time base (4 fsc, 14.318 MHz: 910 ticks a line), no alternating V. */
export const ntscDriver = createCompositeDriver(NTSC)
