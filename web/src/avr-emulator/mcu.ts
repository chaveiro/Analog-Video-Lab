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

/** A timer interrupt: vector (word address) and its bit in the timer's flag (TIFR) and mask (TIMSK) registers. */
export type TimerInterrupt = { vector: number; mask: number }

/** 8-bit Timer0, counting CPU clocks (the only prescaler setting the emulator runs). */
export type Timer0Profile = {
  tcnt: number
  /** Register holding the clock select bits (CS02..CS00) and their mask; CS = 1 counts every CPU clock. */
  clock: { register: number; mask: number }
  tifr: number
  timsk: number
  overflow: TimerInterrupt
  /** Clear Timer on Compare match, where the timer has it: WGM bits (`register` & `mask` == `value`) select it;
   *  the timer counts 0..OCR0A and raises `compare` as it clears. */
  ctc?: { register: number; mask: number; value: number; ocr: number; compare: TimerInterrupt }
}

/**
 * 16-bit Timer1 output compare waveforms (OC1A / OC1B), for boards that use the timer outputs. Registers are the
 * low bytes (high byte = low + 1, written through the shared TEMP register: high byte first). The emulator models
 * the fast PWM modes (WGM 14: TOP = ICR1, 15: TOP = OCR1A) at the CPU clock; other modes leave the pins to PORTx.
 */
export type Timer1Profile = {
  tccrA: number
  tccrB: number
  tcnt: number
  icr: number
  ocrA: number
  ocrB: number
  /** Port pins of OC1A and OC1B. */
  outputA: string
  outputB: string
}

export type McuProfile = {
  name: string
  flashWords: number
  /** SRAM handed to avr8js (the AT90S1200 has none: registers and I/O only). */
  dataBytes: number
  /** End (exclusive) of the I/O space cleared at reset (data addresses from 0x20). */
  ioEnd: number
  eepromBytes: number
  /** Hardware return stack depth (0 = stack in SRAM). */
  hardwareStack: number
  ports: readonly McuPort[]
  /** Analog comparator inputs (ACSR.ACO = AIN0 > AIN1). */
  comparator: { plus: string; minus: string }
  /** avr8js data addresses of the registers the runtime hooks (`eearh`: high address byte, if the EEPROM has one). */
  io: {
    acsr: number
    eecr: number
    eedr: number
    eear: number
    eearh?: number
    wdtcr: number
    sreg: number
  }
  eearMask: number
  timer0: Timer0Profile
  timer1?: Timer1Profile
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
  ioEnd: 0x60,
  eepromBytes: 64,
  hardwareStack: 3,
  ports: [
    { name: 'B', pin: 0x36, ddr: 0x37, port: 0x38, bits: 8 },
    { name: 'D', pin: 0x30, ddr: 0x31, port: 0x32, bits: 7 },
  ],
  comparator: { plus: 'PB0', minus: 'PB1' },
  io: { acsr: 0x28, eecr: 0x3c, eedr: 0x3d, eear: 0x3e, wdtcr: 0x41, sreg: 0x5f },
  eearMask: 0x3f,
  timer0: { tcnt: 0x52, clock: { register: 0x53, mask: 0x07 }, tifr: 0x58, timsk: 0x59, overflow: { vector: 2, mask: 0x02 } },
  watchdogBaseMs: 15,
  interruptExtraCycles: 2,
  eepromReadStallCycles: 4,
}

/**
 * ATmega88: 4K words flash, 1K SRAM (software stack), 512 bytes EEPROM (EEARH), ports B / C (PC0..PC6) / D, one-word
 * vectors (TIMER0_COMPA 14, TIMER0_OVF 16), Timer0 CTC, Timer1 PWM on PB1 (OC1A) / PB2 (OC1B), comparator on
 * PD6 (AIN0) / PD7 (AIN1), WDTCSR (WDP3 not modelled). GPIOR0..2 are plain I/O registers.
 */
const ATMEGA88: McuProfile = {
  name: 'ATmega88',
  flashWords: 4096,
  dataBytes: 1024,
  ioEnd: 0x100,
  eepromBytes: 512,
  hardwareStack: 0,
  ports: [
    { name: 'B', pin: 0x23, ddr: 0x24, port: 0x25, bits: 8 },
    { name: 'C', pin: 0x26, ddr: 0x27, port: 0x28, bits: 7 },
    { name: 'D', pin: 0x29, ddr: 0x2a, port: 0x2b, bits: 8 },
  ],
  comparator: { plus: 'PD6', minus: 'PD7' },
  io: { acsr: 0x50, eecr: 0x3f, eedr: 0x40, eear: 0x41, eearh: 0x42, wdtcr: 0x60, sreg: 0x5f },
  eearMask: 0x1ff,
  timer0: {
    tcnt: 0x46,
    clock: { register: 0x45, mask: 0x07 },
    tifr: 0x35,
    timsk: 0x6e,
    overflow: { vector: 16, mask: 0x01 },
    ctc: { register: 0x44, mask: 0x03, value: 0x02, ocr: 0x47, compare: { vector: 14, mask: 0x02 } },
  },
  timer1: { tccrA: 0x80, tccrB: 0x81, tcnt: 0x84, icr: 0x86, ocrA: 0x88, ocrB: 0x8a, outputA: 'PB1', outputB: 'PB2' },
  watchdogBaseMs: 16,
  interruptExtraCycles: 2,
  eepromReadStallCycles: 4,
}

export const MCU_PROFILES: Readonly<Record<string, McuProfile>> = { AT90S1200, ATMEGA88 }

export const mcuProfile = (name: string): McuProfile | undefined => MCU_PROFILES[name.toUpperCase()]

/** Port pins of a profile, e.g. PB0..PB7, PD0..PD6. */
export const mcuPortPins = (profile: McuProfile): string[] =>
  profile.ports.flatMap((port) => Array.from({ length: port.bits }, (_, bit) => `P${port.name}${bit}`))

/** Port letter and bit of a pin name ('PB3' → { port: 'B', bit: 3 }); null for XTAL and other pins. */
export function parsePortPin(pin: string): { port: string; bit: number } | null {
  const match = /^P([A-G])([0-7])$/.exec(pin)
  return match ? { port: match[1], bit: Number(match[2]) } : null
}
