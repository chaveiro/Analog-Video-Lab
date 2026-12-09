# AVR TV Game board

Ben Ryves's [AVR TV Game](https://benryves.com/avr-tv-game) (2009): an ATmega168 clocked at 20 MHz that generates its
own monochrome PAL composite signal with two resistors, and reads a six-button joypad. It has no video input, no
multiplexer and no sound. The firmware that runs on it (Tetris and Snake) is in
[`firmware/avr-tv-game/`](../../firmware/avr-tv-game/README.md).

The board description below was read from the author's circuit
([`firmware/avr-tv-game/src/circuit.gif`](../../firmware/avr-tv-game/src/circuit.gif)), his page and the firmware
source (`tvtext/config.h`, `joypad.h`). Nothing was measured: the voltages are a model.

## Schematic

![AVR TV Game circuit: ATmega168, 20 MHz crystal, 450R picture and 900R sync resistors, six joypad switches](../../firmware/avr-tv-game/src/circuit.gif)

## Parts

| Part | Use |
|---|---|
| ATmega168 (DIP-28) | the whole picture and the games |
| 20 MHz crystal, 2 × 12–22 pF | CPU clock (20 cycles per µs: the video driver's timing unit) |
| 450R (470R works) | PD7 into the video output: the picture |
| 900R (1K works) | PB0 into the video output: the sync |
| 6 × push-to-make switch | the joypad: Left, Right, Up, Down, Fire 1, Fire 2, from PC0–PC5 to GND |
| RCA jack | composite video to the TV |

## MCU pins

| Pin | Port | `board.json` signal | Use |
|---|---|---|---|
| 13 | PD7 | `videoOut` | picture: 450R into the video output, high = white (the firmware shifts the pixels out on bit 7) |
| 14 | PB0 | `syncOut` | sync: 900R into the video output, low = sync |
| 23 | PC0 | `buttonLeft` | Left: switch to GND (pull-up on) |
| 24 | PC1 | `buttonRight` | Right |
| 25 | PC2 | `buttonUp` | Up |
| 26 | PC3 | `buttonDown` | Down |
| 27 | PC4 | `buttonFire1` | Fire 1 |
| 28 | PC5 | `buttonFire2` | Fire 2 |
| 9 | XTAL1 | `crystalIn` | 20 MHz crystal |
| 10 | XTAL2 | `crystalOut` | 20 MHz crystal |

The other pins are not wired. The firmware writes PORTC0–5 high (`JOY_PORT |= JOY_ALL`): the internal pull-ups hold the
buttons' pins high, and a pressed button reads 0.

## Video output

The two pins are summed into the video RCA by their resistors and loaded by the TV's 75R. Output levels of the model
(AVR pins 5 V / 0 V through 25R):

| PB0 (sync) | PD7 (picture) | Output | PAL |
|---|---|---|---|
| low | low | 0 V | sync tip (0 V) |
| high | low | 0.33 V | black / blanking (0.3 V) |
| high | high | 0.96 V | white (1.0 V) |
| low | high | 0.64 V | not used (the firmware clears PD7 with the sync) |

## In the lab

`board.json` names the drivers that model these circuits:

- `boardDriver`: `resistor-sum` (`web/src/drivers/board/resistorSum.ts`): the sync and picture pins, each through its
  series resistor (`ohms` in `board.json`), solved as a resistor network into 75R (a driven pin 5 V / 0 V through
  25R, an input with its pull-up 5 V through 35K, an open input nothing). Its output is a DC level that changes with
  the PORTB / PORTD (and DDR) writes, one cycle after the `OUT`. The board generates its whole composite: it takes no
  video input.
- `videoDriver`: `pal`: the TV screen decodes the monochrome composite with the PAL composite receiver; the warning
  sign lists what departs from the standard (4 µs line syncs, 28 µs broad pulses, no equalizing pulses: the
  firmware's 4 µs half-line pulses, progressive fields).
- `audioDriver`: `none`.
- `keymapDriver`: `buttons-to-gnd` (`web/src/drivers/keymap/buttonsToGnd.ts`): the six switches; a pressed button
  reads 0, a released one its pull-up. The firmware's `keymap` plays them from the keyboard (see
  [the firmware](../../firmware/avr-tv-game/README.md#in-the-lab)).

## Files

| File | Content |
|---|---|
| [`board.json`](board.json) | board definition for the lab ([schema](../board.schema.json)) |
| [`firmware/avr-tv-game/src/circuit.gif`](../../firmware/avr-tv-game/src/circuit.gif) | the author's circuit |
