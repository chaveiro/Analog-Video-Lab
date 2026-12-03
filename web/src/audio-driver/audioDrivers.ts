import type { AudioDriver } from './audioDriver'
import { r2rDacPhasorDriver } from './r2rDac-phasor'
import { spectralInversionCv11Driver } from './spectralInversion-cv11'
import { spectralInversionV6Driver } from './spectralInversion-v6'

/** board.json `audioDriver` for a board without audio switching. */
export const NO_AUDIO_DRIVER = 'none'

/** Audio drivers by the name a board.json gives in `audioDriver`. Register new drivers here. */
export const AUDIO_DRIVERS: Readonly<Record<string, AudioDriver>> = {
  'spectralInversion-cv11': spectralInversionCv11Driver,
  'spectralInversion-v6': spectralInversionV6Driver,
  'r2rDac-phasor': r2rDacPhasorDriver,
}

export const audioDriverNamed = (name: string): AudioDriver | undefined => AUDIO_DRIVERS[name]
