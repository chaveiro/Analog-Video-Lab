import { palDriver } from './pal'
import type { VideoStandardDriver } from './videoDriver'

/** Active video standard. Swap for another `VideoStandardDriver` (e.g. NTSC) here. */
export const videoDriver: VideoStandardDriver = palDriver
