/**
 * MCU profiles by the model a firmware.json names in `mcu` (== the source's `.device`). Sizes, I/O map, ports and
 * timing quirks of each model live here; avrBoard.ts runs any profile on the avr8js core. Ports are named by
 * letter ('B', 'D'); pins as board.json / firmware.json write them ('PB3').
 */

export type McuPort = {
  /** Port letter: pins are P<name><bit>. */
  name: string
  /** avr8js data addresses (I/O address + 0x20) of PINx, DDRx, PORTx. */
  pin: number
  ddr: number
  port: number
  /** Bits that exist (PD7 does not on the AT90S1200). */
  bits: number
}

export type McuProfile = {
  name: string
  flashWords: number
  /** Data space handed to avr8js (registers and I/O; the AT90S1200 has no SRAM). */
  dataBytes: number
  eepromBytes: number
  /** Hardware return stack depth (0 = stack in SRAM). */
  hardwareStack: number
  ports: readonly McuPort[]
  /** Analog comparator inputs (ACSR.ACO = AIN0 > AIN1). */
  comparator: { plus: string; minus: string }
  /** avr8js data addresses of the registers the runtime hooks. */
  io: {
    acsr: number
    eecr: number
    eedr: number
    eear: number
    tcnt0: number
    tccr0: number
    tifr: number
    timsk: number
    wdtcr: number
    sreg: number
  }
  eearMask: number
  /** Timer0 overflow vector (word address). */
  timer0OverflowVector: number
  /** Watchdog timeout at prescaler 0, in ms (doubles per WDP step). */
  watchdogBaseMs: number
  /** Interrupt response cycles avr8js does not charge. */
  interruptExtraCycles: number
  /** CPU halt after an EEPROM read. */
  eepromReadStallCycles: number
}

const AT90S1200: McuProfile = {
  name: 'AT90S1200',
  flashWords: 512,
  dataBytes: 512,
  eepromBytes: 64,
  hardwareStack: 3,
  ports: [
    { name: 'B', pin: 0x36, ddr: 0x37, port: 0x38, bits: 8 },
    { name: 'D', pin: 0x30, ddr: 0x31, port: 0x32, bits: 7 },
  ],
  comparator: { plus: 'PB0', minus: 'PB1' },
  io: { acsr: 0x28, eecr: 0x3c, eedr: 0x3d, eear: 0x3e, tcnt0: 0x52, tccr0: 0x53, tifr: 0x58, timsk: 0x59, wdtcr: 0x41, sreg: 0x5f },
  eearMask: 0x3f,
  timer0OverflowVector: 2,
  watchdogBaseMs: 15,
  interruptExtraCycles: 2,
  eepromReadStallCycles: 4,
}

export const MCU_PROFILES: Readonly<Record<string, McuProfile>> = { AT90S1200 }

export const mcuProfile = (name: string): McuProfile | undefined => MCU_PROFILES[name.toUpperCase()]

/** Port pins of a profile, e.g. PB0..PB7, PD0..PD6. */
export const mcuPortPins = (profile: McuProfile): string[] =>
  profile.ports.flatMap((port) => Array.from({ length: port.bits }, (_, bit) => `P${port.name}${bit}`))

/** Port letter and bit of a pin name ('PB3' → { port: 'B', bit: 3 }); null for XTAL and other pins. */
export function parsePortPin(pin: string): { port: string; bit: number } | null {
  const match = /^P([A-G])([0-7])$/.exec(pin)
  return match ? { port: match[1], bit: Number(match[2]) } : null
}
