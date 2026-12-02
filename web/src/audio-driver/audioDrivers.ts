import type { AudioDriver } from './audioDriver'
import { spectralInversionDriver } from './spectralInversion'

/** firmware.json `audioDriver` for a program that does not handle audio. */
export const NO_AUDIO_DRIVER = 'none'

/** Audio drivers by the name a firmware.json gives in `audioDriver`. Register new drivers here. */
export const AUDIO_DRIVERS: Readonly<Record<string, AudioDriver>> = { spectralInversion: spectralInversionDriver }

export const audioDriverNamed = (name: string): AudioDriver | undefined => AUDIO_DRIVERS[name]
