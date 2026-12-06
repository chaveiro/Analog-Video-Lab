import { buttonsToGndDriver } from './buttonsToGnd'
import type { KeymapDriver } from './keymapDriver'

/** board.json `keymapDriver` (the default) for a board without buttons. */
export const NO_KEYMAP_DRIVER = 'none'

/** Keymap drivers by the name a board.json gives in `keymapDriver`. Register new drivers here. */
export const KEYMAP_DRIVERS: Readonly<Record<string, KeymapDriver>> = {
  'buttons-to-gnd': buttonsToGndDriver,
}

export const keymapDriverNamed = (name: string): KeymapDriver | undefined => KEYMAP_DRIVERS[name]
