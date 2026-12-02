# Overlay firmware – text over a PAL picture

A program for the V41 board (AT90S1200 @ 10 MHz, 4051 multiplexer; see
[the hardware notes](../../hardware/v41/README.md)). It locks to an existing PAL signal on X1 pin 20 and writes a
text from the EEPROM in a black box at the bottom left of the picture. The picture passes through unchanged
(`vn`); only on the box lines does the 4051 switch to black (`pr`) and, for the letter pixels, to the
inverted video (`vi`).

> Checked only in emulation (the lab's AVR board model), not on real hardware.

> The board has no fixed white level, so the letters are the **inverted picture**: white where the picture
> behind them is black, dark where it is white. A true white needs a white DC level on a spare 4051 input
> (X3, X6 or X7) and `LETTER` in `overlay.asm` set to that code. (On the V5 / V6, X3 carries a 2-bit resistor
> DAC from PB5 / PB7, see the [V5 4051 inputs](../../hardware/v5/README.md#4051-inputs); its levels have not
> been checked against white.)

| File | What it is |
|---|---|
| [`overlay.asm`](overlay.asm) | The firmware |
| [`overlay_text.inc`](overlay_text.inc) | EEPROM image of the text ("Hello World"), included by `overlay.asm` |
| [`tools/overlaytext.py`](tools/overlaytext.py) | Writes `overlay_text.inc` and `overlay-eeprom.hex` from a text (5x7 font inside) |
| [`tools/build.py`](tools/build.py) | Assembles `overlay.asm` with avra: `overlay.hex` and `overlay-eeprom.hex` (see [Build](#build)) |
| [`overlay.hex`](overlay.hex) | Assembled flash image |
| [`overlay-eeprom.hex`](overlay-eeprom.hex) | EEPROM image, Intel HEX |
| [`firmware.json`](firmware.json) | Manifest: board, MCU, clock, drivers, ports – see [Manifest](#manifest) |

## Manifest

| Program | Board | MCU, clock | Video / audio driver | Input → output | Flash / EEPROM |
|---|---|---|---|---|---|
| `overlay` (Overlay) | [`v41`](../../hardware/v41/README.md) | AT90S1200, 10 MHz | `pal` / `none` | `source` → `tv1` (screen *Overlay*) | `overlay.asm` → `overlay.hex` / `overlay-eeprom.hex` |

Ports mapped to the board's signals: PB0 `syncComparatorPlus`, PB1 `syncComparatorMinus`, PB3 `vcxoPull`,
PB4 `clamp`, PD3 `muxA`, PD4 `muxB`, PD5 `muxC`. The V5 and V6 boards have the same port functions (their 4051
select lines are named the other way round, PD5 `muxA`, but give the same mux codes), so it runs on them too.

Audio driver `none`: the program does not touch audio. On the V5 / V6 it sets `DDRB = FC` and writes PB5 low,
so SOM_INV keeps the audio normal (never inverted), and `DDRD = 38` leaves SOM_DIR (PD0) an input: the board's
R45 passes the original audio on the V5 and the filtered normal audio on the V6
([V5 audio path](../../hardware/v5/README.md#audio-path)).

## How it works

| | |
|---|---|
| Lock | every line the sync edge is sampled with 1-cycle resolution (0.1 µs); Timer0 times the rest of the line from it. Edge outside the window: search mode (0.3 µs jitter) until the next line. PB3 (VCXO pull) alternates every line |
| Field | broad pulses seen in the second half of a line: 2 in a row = field 1 (lines 1, 2), 3 = field 2 (lines 313–315) |
| Box | lines 266–297 of field 1 and 579–610 of field 2: 2 empty lines, 7 glyph rows of 4 lines, 2 empty lines; starts 14.7 µs after the sync edge |
| Letters | 5x7 font, 0.5 µs per pixel, 4 lines per pixel row in each field, 3.1 µs per character, up to 11 characters |
| Size | 398 of 512 words, no interrupts, 1 stack level |

The EEPROM holds the text, not a picture:

| Address | Content |
|---|---|
| 0 | `N`, the number of characters (1..11; 0 or `FF` = no text) |
| 1..N | the text, ASCII |
| N+1.. | 7 row bytes per distinct character other than space, in order of first appearance (bit 7 = leftmost pixel) |

At power-up the firmware maps each character to its glyph. Each glyph row is read from the EEPROM into
registers r11–r21 in two parts: characters 0–5 at the end of the line before the row starts, 6–10 around
the clamp pulse. Every EEPROM read halts the CPU for 4 cycles, too slow to do while drawing.

## Change the text

```
python3 firmware/overlay/tools/overlaytext.py "Hello World" --show    # preview only
python3 firmware/overlay/tools/overlaytext.py "Hello World"           # writes overlay_text.inc + overlay-eeprom.hex
```

Only the EEPROM changes, the flash stays the same:
`avrdude -p 1200 -c <programmer> -U eeprom:w:firmware/overlay/overlay-eeprom.hex:i`. The 64-byte EEPROM
limits the number of distinct characters ("Hello World": 7 glyphs, 61 bytes).

## Build

```
python3 firmware/overlay/tools/build.py     # avra: overlay.hex + overlay-eeprom.hex
```

The EEPROM image comes from `overlay_text.inc` (written by `tools/overlaytext.py`). With AVRASM2 instead:
`avrasm2 -fI overlay.asm -o overlay.hex -e overlay.eep`.

`T_WIN` (the edge window) was tuned in the emulator: the lock holds for 243..245. On a real board, check that
the box stays still; if it jitters, move `T_WIN` by one.

## Try it in the lab

Firmware panel (☰ → Firmware): pick **Text Overlay** and **Load firmware**. The lab loads `overlay.hex` and
`overlay-eeprom.hex` from this folder (as named in `firmware.json`) and shows the result on the *Overlay* screen.
