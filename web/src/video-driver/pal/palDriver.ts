import { createCompositeDriver } from '../composite/compositeDriver'
import { PAL } from './palStandard'

/** PAL video driver: the composite driver on the PAL standard. */
export const palDriver = createCompositeDriver(PAL)
