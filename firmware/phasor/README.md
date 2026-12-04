# Phasor

[Phasor](https://www.linusakesson.net/scene/phasor/index.php) is Linus Åkesson's (lft) demo for the Console /
Real Wild competition at Breakpoint 2010 (2nd place, [Pouët](https://www.pouet.net/prod.php?which=54558)): an
ATmega88 clocked at 17.73447 MHz generates a colour PAL composite picture and four-channel music on its own,
with a handful of resistors, two transistors and two diodes ([board](../../hardware/phasor/README.md)). There is
no video input: the lab runs it on a board that makes the whole signal, decoded by a PAL receiver model.

The files in [`firmware/`](firmware) and [`src/`](src) are the author's release (`lft-phasor-src.tgz` on the
project page), kept exactly as published: the flash and EEPROM images the lab runs, the fuse settings, the
GNU assembler sources (`avr-gcc`, with `pack.c` generating the compressed graphics and song data) and, in
[`schematics/`](schematics), the ASCII schematic and the breadboard layout. The firmware, sources and schematics
are Linus Åkesson's work.

## Manifest

| Program | Board | MCU, clock | Input → output | Flash / EEPROM |
|---|---|---|---|---|
| `demo` (Phasor) | [`phasor`](../../hardware/phasor/README.md) | ATmega88, 17.73447 MHz | `none` → `tv1` (screen *Phasor*) | `firmware/flash.hex` (original, 4096 words) / `phasor-eeprom.hex` (from the original `firmware/eeprom.raw`) |

Ports mapped to the board's signals: PB1 `videoEnableB` (OC1A), PB2 `videoEnableA` (OC1B), PC0–PC5
`audioDac0`–`audioDac5`, PD0–PD3 `videoDacA0`–`videoDacA3`, PD4–PD7 `videoDacB0`–`videoDacB3`. `input` is `none`:
the program has no video input. No `asm`: the flash image is not rebuilt here (it needs avr-gcc, see
`src/Makefile`).

## How it works

From the author's notes and the sources (`src/video.S`, `src/main.S`):

- **Clock = 4 × subcarrier.** At 17.73447 MHz each CPU cycle is a quarter of a colour subcarrier period, and a
  64 µs line is 1135 cycles (283.75 subcarrier periods).
- **Half-rate colour.** PAL inverts the V component on every other line and a TV averages each line with the one
  before it (the delay line). Sending different values on odd and even lines, the demo needs only two values per
  subcarrier period (U + V, then −U − V on one line; U − V, −U + V on the next) instead of four, and the TV's
  averaging turns them into one solid colour.
- **Timer-made carrier.** Timer1 (fast PWM, TOP = 3) makes complementary 2-cycle square waves on OC1A / OC1B;
  through two diodes they pick which PORTD nibble DAC drives the output, so one `out PORTD` sets both halves of
  the carrier and the hardware alternates them.
- **Line interrupt.** Timer0 in CTC mode interrupts every 227 cycles (OCR0A = 226); the handler reads TCNT0 to
  remove the interrupt latency (it must read 17..24, or the delay loop runs away: a useful check of an emulator's
  interrupt timing), serves one interrupt in five (1135 cycles = one line) and skips the others. Each
  line it runs the sound routine (one sample to PORTC), writes the line sync, then the colour burst (PORTD
  `0x22` / `0x33` / `0x44` every cycle, the burst phase swapped every two lines) and jumps to the effect's line
  routine. The fields are progressive, 312 lines each (no half-line offset: 624-line frames), with 2 µs equalizing and 30 µs broad
  pulses.
- **Music.** Four channels (triangle, filtered and plain pulse, noise) mixed into the 6-bit PORTC DAC at the line
  rate (15.625 kHz); the play routine runs once per frame in the vertical blanking.
- **Data.** Graphics are compressed in the flash and in the 512-byte EEPROM (`unpack.S`, `rle.S`).

## In the lab

- **MCU:** the emulator's ATmega88 profile (`web/src/avr-emulator/mcu.ts`): 4K words flash, 1K SRAM, 512-byte
  EEPROM, Timer0 CTC with the compare-match interrupt (vector 14), Timer1 fast PWM outputs worked out from its
  registers (no per-cycle work), GPIOR registers, interrupt response 4 cycles.
- **Board:** `dac-phasor` turns PORTD and the Timer1 waveforms into the video output: one *level pair* (two DAC
  levels, the period, the duty and the timer phase) per PORTD write.
- **TV screen:** the PAL driver decodes the composite as a colour TV does: sampled at 4 × the subcarrier on the
  board's clock, sync separation (the 312-line fields are shown line-doubled), burst-locked U / V demodulation
  with a TV's ~1 MHz U / V bandwidth, the PAL delay line, a burst gate after the sync's trailing edge (the Phasor's
  burst runs about 4.5–6.8 µs after 0H, 1 µs before the norm's) and ACC on it; luma with a fixed gain (no AGC).
- **Sound:** `r2rDac-phasor` plays the PORTC DAC through the coupling capacitor; the Phasor screen is heard by
  default (☰ Sound must be on, and the browser needs a click first).

What was checked, on the emulator only: the line interrupt keeps exact 1135-cycle lines and regular field syncs;
the decoded pictures show the demo's scenes (*lft presents*, the quilt, the *phasor* title, the skyline, the parrot,
the greetings, the cube) and their hues are within about 25° of the YouTube capture of a real board
([high quality video](https://www.youtube.com/watch?v=sFCxV5PsusQ)). On a slow machine the emulator may run a
little under 25 frames per second (the MCU Emulator panel shows the firmware frame rate).

## Tools

`tools/build.py` checks the flash image (Intel HEX checksums, size) and writes `phasor-eeprom.hex`, the EEPROM
image as Intel HEX (the format `firmware.json` takes), from the original `firmware/eeprom.raw`:

```
python3 firmware/phasor/tools/build.py
```

## Files

| Path | Content |
|---|---|
| `firmware/flash.hex`, `firmware/eeprom.raw`, `firmware/fuse_bits_readme.txt` | the original images and fuse settings |
| `src/` | the original sources (`video.S`: line interrupt, sync, burst, sound; `main.S`: story; effects; `music.S`; `pack.c`) |
| `schematics/` | the ASCII schematic and the breadboard layout |
| `phasor-eeprom.hex` | `eeprom.raw` as Intel HEX (`tools/build.py`) |
| `firmware.json` | the lab manifest ([schema](../firmware.schema.json)) |
