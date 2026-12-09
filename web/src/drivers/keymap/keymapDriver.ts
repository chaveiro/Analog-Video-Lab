import type { SignalSupport } from '../../core/signals'

/**
 * Keymap driver contract.
 *
 * A board's buttons (board.json pins whose signals the driver handles, e.g. `buttonLeft`) are pressed through a
 * virtual joystick: the standard controls below, played from the keyboard (and later from an on-screen touch
 * joystick). board.json `keymapDriver` names the driver, which models how a pressed button reaches its MCU pin (e.g. a
 * push-to-make switch to GND); firmware.json `keymap` maps the firmware's ports to controls, `keys` overrides the
 * default key of a control. The board runtime (avrBoard.ts) reads the pins through the driver whenever the firmware
 * reads PINx. Pure code: it runs in the board workers.
 */
export interface KeymapDriver {
  readonly name: string
  readonly description: string
  /** How the driver handles a board signal (a button it models), or null. */
  signal(name: string): SignalSupport | null
  /** Level read on a button pin that is an input: pressed or not, with the pin's pull-up on (PORTx bit set) or not. */
  pinLevel(pressed: boolean, pullUp: boolean): boolean
}

/** Virtual joystick controls (bit `index` in the control word the UI sends): a D-pad, A / B, Start / Select. */
export const JOYSTICK_CONTROLS = ['up', 'down', 'left', 'right', 'a', 'b', 'start', 'select'] as const
export type JoystickControl = (typeof JOYSTICK_CONTROLS)[number]

export const controlIndex = (name: string): number => JOYSTICK_CONTROLS.indexOf(name as JoystickControl)

/** Default key of each control, as `KeyboardEvent.code` (the physical key, whatever the layout or Shift). */
export const DEFAULT_KEYS: Readonly<Record<JoystickControl, string>> = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  a: 'KeyZ',
  b: 'KeyX',
  start: 'Enter',
  select: 'ShiftRight',
}

/** A `KeyboardEvent.code`: letters, digits, arrows, function and named keys ('KeyZ', 'Digit1', 'ArrowUp', 'F2',
 *  'Space', 'Enter', 'ShiftRight', 'Numpad8', ...). */
export const isKeyCode = (code: string) => /^[A-Z][A-Za-z0-9]*$/.test(code)

const ARROWS: Readonly<Record<string, string>> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }
/** A `KeyboardEvent.code` as shown to the user: arrows as ↑ ↓ ← →, KeyZ as Z, Digit1 as 1, others as they are. */
export const keyLabel = (code: string) => ARROWS[code] ?? code.replace(/^(Key|Digit)(?=.)/, '')

/** A firmware port pressed by a control (firmware.json `keymap`), as the board runtime uses it. */
export type KeymapPin = { port: string; bit: number; control: number }
