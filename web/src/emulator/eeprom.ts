import { parseEepromHex } from './ihex'

/** EEPROM images: the erased state, image text → bytes, comparison (edited vs held by the running AVR). */

/** Factory state: every EEPROM byte erased to 0xFF. */
export const erasedEeprom = (size = 64): Uint8Array<ArrayBuffer> => new Uint8Array(size).fill(0xff)

/** Same EEPROM contents (e.g. edited bytes vs. those held by the running AVR). */
export const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index])

/** EEPROM image text -> bytes of an EEPROM of `size` (missing bytes stay erased). */
export function eepromFromHex(text: string, size: number): Uint8Array<ArrayBuffer> {
  const bytes = erasedEeprom(size)
  bytes.set(parseEepromHex(text, size))
  return bytes
}
