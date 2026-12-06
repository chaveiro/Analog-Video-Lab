# AVR TV Game (Tetris and Snake)

Ben Ryves's [AVR TV Game](https://benryves.com/avr-tv-game) (version 2.0, 2009-12-05): Tetris and Snake for an
ATmega168 at 20 MHz, on a PAL TV, with a very simple circuit. A menu at power-up picks Tetris, Snake or Options. The
picture is his *tvText* library: a 24 × 16 character text screen (8-pixel-wide characters), drawn in black on white
(inverted). It runs on the [AVR TV Game board](../../hardware/avr-tv-game/README.md) (two resistors and six buttons);
there is no video input and no sound.

The files in [`src/`](src) are the author's, kept as released (the
[original zip](https://benryves.com/uploads/files/tvtext/tetris-and-snake-2.0-2009.12.05.zip)), with their
[`licence.txt`](src/licence.txt) (MIT, © 2009 Ben Ryves). This README replaces the original
[`readme.txt`](src/readme.txt) (one line: *an implementation of Tetris and Snake for the ATmega168 by Ben Ryves*).
Martin Šustek's version adds Sokoban ([his site](http://www.martin-sustek.cz/avr-tv-game-sokoban/), Czech); it is not
included.

## Manifest

| Program | Board | MCU, clock | Input → output | Flash / EEPROM |
|---|---|---|---|---|
| `avr-tv-game` (Tetris & Snake) | [`avr-tv-game`](../../hardware/avr-tv-game/README.md) | ATmega168, 20 MHz | `none` → `tv1` (screen *AVR TV Game*) | `src/AVR TV Game.hex` (original, avr-gcc build of `src/`) / erased (`null`) |

Ports mapped to the board's signals: PB0 `syncOut`, PD7 `videoOut`, PC0–PC5 `buttonLeft`, `buttonRight`, `buttonUp`,
`buttonDown`, `buttonFire1`, `buttonFire2`. `keymap` plays the buttons from the lab's virtual joystick: PC0 `left`,
PC1 `right`, PC2 `up`, PC3 `down`, PC4 `a` (Fire 1), PC5 `b` (Fire 2). `input` is `none`: the program makes the whole
signal. No `asm`: the image is built with avr-gcc, not with the lab's avra tools (no makefile was released).

## How it works

From the source ([`src/tvtext/driver.S`](src/tvtext/driver.S), [`src/tvtext/tvtext.c`](src/tvtext/tvtext.c),
[`src/main.c`](src/main.c)):

- **One interrupt per sync edge.** Timer1 runs at the CPU clock in CTC mode (mode 4, TOP = OCR1A) and raises
  `TIMER1_COMPA_vect` at each step of the signal. The handler jumps to the next step through a function pointer and
  sets OCR1A to that step's length (`cycles_us(us) = us × 20 − 1`).
- **Jitter correction.** The interrupt is entered after an instruction of 1 to 4 cycles. The handler leaves CTC
  (`TCCR1B = CS10`: normal mode, the count goes on), reads `TCNT1L` and spends 2 to 4 cycles more on its low two
  bits, so the picture starts on the same cycle on every line; it sets CTC again on exit.
- **Field.** 5 broad pulses (28 µs low, 4 µs high), 6 short pulses (4 µs low, half lines), 304 picture lines (4 µs
  sync, 60 µs of back porch and picture), 6 short pulses: 312.5 lines, the same every field (progressive, 50 Hz).
- **Picture.** 16 text rows of 24 characters, placed by `tvtext_offset_x` / `tvtext_offset_y`: each font row byte
  goes out on PORTD bit 7 one pixel at a time (`TVTEXT_PICTURE_BIT` must be 7). The whole port is
  written, so PD0–PD6 are not usable. `TVTEXT_INVERTED` (set in `main`) XORs every byte: black on white.
- **Joypad.** The buttons pull PC0–PC5 to GND; `main` turns the pull-ups on and reads `~PINC`.

## Controls

| Screen | Arrows (↑ ↓ ← →) | Fire 1 (Z) | Fire 2 (X) |
|---|---|---|---|
| menu | Up / Down: choose Tetris, Snake or Options | start it | |
| Tetris level, Snake maze and speed | pick | confirm | back to the menu (level, maze) |
| Tetris | Left / Right: move; Up: rotate; Down (held): drop | rotate | |
| Snake | steer | | |
| Options | move the picture to fit the TV | back to the menu | invert the screen |
| game over | | back | |

## Build (author's release)

The release has no makefile. Build `src/` with avr-gcc for the ATmega168 at `F_CPU` 20000000 (the video driver
counts 20 cycles per µs) and program the flash with the 20 MHz external crystal fuses. The lab does not rebuild it:
it runs the released image.

## In the lab

- **MCU:** the emulator's ATmega168 profile (`web/src/avr-emulator/mcu.ts`): the ATmega88 with 8K words flash and
  two-word vectors, Timer1 in CTC (mode 4) and normal mode with its compare A interrupt (TIMSK1 / TIFR1) and TCNT1
  reads, as the driver's jitter correction needs. Timer2 is not modelled (unused).
- **Board:** `resistor-sum` turns PB0 and PD7 into the video output, `buttons-to-gnd` the joypad (see the
  [board notes](../../hardware/avr-tv-game/README.md#in-the-lab)).
- **Keys:** the lab's virtual joystick plays the buttons from the keyboard: arrows, Z (Fire 1), X (Fire 2), while the
  page has the focus (not in a form field). firmware.json `keys` could map other keys (`KeyboardEvent.code`).
- **TV screen:** the PAL composite receiver, locked, with the warning sign listing what departs from the standard
  (4 µs line syncs, 28 µs broad pulses, no equalizing pulses, progressive fields).
- **Validation (emulator only):** the menu, Tetris and Snake run and are played from the keyboard; the regression
  test (`web/tests/regression.ts`) runs the menu with Down pressed. About 30 ms of emulation per 20 ms frame headless
  in a VM (as the Phasor demo).

## Files

| File | Content |
|---|---|
| [`firmware.json`](firmware.json) | manifest for the lab ([schema](../firmware.schema.json)) |
| [`src/AVR TV Game.hex`](src/AVR%20TV%20Game.hex) | the released flash image the lab runs |
| [`src/main.c`](src/main.c) | menu: game selection with previews |
| [`src/tetris.c`](src/tetris.c), [`src/snake.c`](src/snake.c), [`src/options.c`](src/options.c) | the games and the screen options |
| [`src/tvtext/`](src/tvtext) | the tvText library: the PAL video driver (`driver.S`), text functions, fonts, `config.h` (pins) |
| [`src/joypad.h`](src/joypad.h) | joypad pins (PORTC) |
| [`src/circuit.gif`](src/circuit.gif) | the circuit |
| [`src/resources/`](src/resources) | the font (PNG, FON) |
| [`src/licence.txt`](src/licence.txt) | MIT, © 2009 Ben Ryves |
