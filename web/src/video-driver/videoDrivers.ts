import { ntscDriver } from './ntsc/ntscDriver'
import { palDriver } from './pal/palDriver'
import { vgaDriver } from './vga/vgaDriver'
import type { PlannedVideoDriver, VideoStandardDriver } from './videoDriver'

/**
 * Video drivers by the name a board.json gives in `videoDriver` (e.g. "pal"). A composite standard is added as data
 * (`<name>/<name>Standard.ts` + `createCompositeDriver`); another kind of signal implements `VideoStandardDriver`.
 */
export const VIDEO_DRIVERS: Readonly<Record<string, VideoStandardDriver>> = { pal: palDriver }

/** Named for boards to come, not implemented yet: a board naming one cannot load (validation says so). */
export const PLANNED_VIDEO_DRIVERS: Readonly<Record<string, PlannedVideoDriver>> = { ntsc: ntscDriver, vga: vgaDriver }

/** Driver used before a firmware is loaded (source sampling, the Source TV). */
export const DEFAULT_VIDEO_DRIVER = 'pal'

export const videoDriverNamed = (name: string): VideoStandardDriver | undefined => VIDEO_DRIVERS[name]

/** The named driver, or the default one when the name is unknown (validation reports it). */
export const videoDriverFor = (name: string | undefined): VideoStandardDriver =>
  (name && VIDEO_DRIVERS[name]) || VIDEO_DRIVERS[DEFAULT_VIDEO_DRIVER]
