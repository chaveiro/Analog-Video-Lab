import { palDriver } from './pal'
import type { VideoStandardDriver } from './videoDriver'

/**
 * Video drivers by the name a firmware.json gives in `videoDriver` (e.g. "pal"). Add another standard
 * (e.g. NTSC) by implementing `VideoStandardDriver` and registering it here.
 */
export const VIDEO_DRIVERS: Readonly<Record<string, VideoStandardDriver>> = { pal: palDriver }

/** Driver used before a firmware is loaded (source sampling, the Original panel). */
export const DEFAULT_VIDEO_DRIVER = 'pal'

export const videoDriverNamed = (name: string): VideoStandardDriver | undefined => VIDEO_DRIVERS[name]

/** The named driver, or the default one when the name is unknown (validation reports it). */
export const videoDriverFor = (name: string | undefined): VideoStandardDriver =>
  (name && VIDEO_DRIVERS[name]) || VIDEO_DRIVERS[DEFAULT_VIDEO_DRIVER]
