import type { KeymapDriver } from './keymapDriver'

/**
 * Push-to-make buttons between their MCU pin and GND (e.g. the AVR TV Game's joypad on PC0-PC5): a pressed button pulls
 * the pin low; released, the pin reads its pull-up (high when the firmware sets the PORTx bit, otherwise taken as low:
 * an open input). Board signals `button<Name>` (buttonLeft, buttonFire1, ...).
 */
export const buttonsToGndDriver: KeymapDriver = {
  name: 'buttons-to-gnd',
  description: 'push-to-make buttons from the pins to GND: pressed reads low, released reads the pull-up',
  signal: (name) => /^button[A-Z0-9]/.test(name)
    ? { role: 'button', note: 'push-to-make to GND: pressed reads low (the pin needs its pull-up)' }
    : null,
  pinLevel: (pressed, pullUp) => !pressed && pullUp,
}
