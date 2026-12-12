import { ntscDriver } from './ntsc/ntscDriver'
import { palDriver } from './pal/palDriver'
import { avgaDriver } from './avga/avgaDriver'
import { vgaDriver } from './vga/vgaDriver'
import { isCompositeDriver, type CompositeVideoDriver, type PlannedVideoDriver, type VideoStandardDriver } from './videoDriver'

/**
 * Video drivers by the name a board.json gives in `videoDriver` (e.g. "pal"). A composite standard is added as data
 * (`<name>/<name>Standard.ts` + `createCompositeDriver`); another kind of signal implements `VideoStandardDriver`.
 */
export const VIDEO_DRIVERS: Readonly<Record<string, VideoStandardDriver>> = { pal: palDriver, ntsc: ntscDriver, avga: avgaDriver }

/** Named for boards to come, not implemented yet: a board naming one cannot load (validation says so). */
export const PLANNED_VIDEO_DRIVERS: Readonly<Record<string, PlannedVideoDriver>> = { vga: vgaDriver }

/** Driver used before a firmware is loaded (the signal model of the source, the scope). */
export const DEFAULT_VIDEO_DRIVER = 'pal'

/** Names of the composite standards, in registry order: the Source TV's encoder choices. */
export const COMPOSITE_STANDARDS: readonly string[] = Object.keys(VIDEO_DRIVERS).filter((name) => isCompositeDriver(VIDEO_DRIVERS[name]))

/** The named driver if it is a composite one. */
export const compositeDriverFor = (name: string): CompositeVideoDriver | undefined => {
  const driver = VIDEO_DRIVERS[name]
  return driver && isCompositeDriver(driver) ? driver : undefined
}

export const videoDriverNamed = (name: string): VideoStandardDriver | undefined => VIDEO_DRIVERS[name]

/** The named driver, or the default one when the name is unknown (validation reports it). */
export const videoDriverFor = (name: string | undefined): VideoStandardDriver =>
  (name && VIDEO_DRIVERS[name]) || VIDEO_DRIVERS[DEFAULT_VIDEO_DRIVER]
