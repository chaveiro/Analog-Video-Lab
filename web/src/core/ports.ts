/** Port letter and bit of an AVR pin name ('PB3' → { port: 'B', bit: 3 }); null for XTAL and other pins. */
export function parsePortPin(pin: string): { port: string; bit: number } | null {
  const match = /^P([A-G])([0-7])$/.exec(pin)
  return match ? { port: match[1], bit: Number(match[2]) } : null
}
