# AVR NTSC (ntsc-avr)

Sagar G V's [ntsc-avr](https://github.com/s-gv/ntsc-avr) (2014): colour NTSC video from an ATmega16, with no NTSC
encoder chip. A discussion of the NTSC implementation with microcontrollers is on his
[blog](http://sagargv.blogspot.com/2014/07/ntsc-demystified-color-demo-with.html) (part 7 of *NTSC demystified*).
The firmware draws a colour palette: sixteen colours from left to right (every combination of four subcarrier
phases) and sixteen luma steps from top to bottom. It runs on the [AVR NTSC board](../../hardware/avr-ntsc/README.md)
(an ATmega16 at 14.31818 MHz, a 74LS195 ring counter and a resistor network); there is no video input and no sound.

The files in [`src/`](src), [`bin/`](bin), [`schematics/`](schematics), [`figures/`](figures),
[`photos/`](photos), the [`Makefile`](Makefile) and the [`LICENSE`](LICENSE) (MIT) are the author's, kept as
released; this README replaces the original one (its content is below).

![The palette on the author's flat screen TV (interlaced build)](photos/NTSC_Interlaced_Atmega16_Color_Palette_TFT.JPG)

## Manifest

| Program | Board | MCU, clock | Input → output | Flash / EEPROM |
|---|---|---|---|---|
| `avr-ntsc-palette` (NTSC palette) | [`avr-ntsc`](../../hardware/avr-ntsc/README.md) | ATmega16, 14.31818 MHz | `none` → `tv1` (screen *AVR NTSC*) | `bin/NTSC_mega16.hex` (original, avr-gcc build of `src/`) / erased (`null`) |

Ports mapped to the board's signals: PA0–PA3 `lumaDac0`–`lumaDac3`, PA4 `chromaGateA`, PA5 `chromaGateB`, PA6
`chromaGateC`, PA7 `chromaGateD`, PD5 `syncPwm` (OC1A), PD7 `ringLoad`. `input` is `none`: the program makes the
whole signal. No `asm`: the image is built with avr-gcc (`make`), not with the lab's avra tools.

## How it works

From the source ([`src/NTSC_mega16_Color_Palette.c`](src/NTSC_mega16_Color_Palette.c)) and the blog:

- **Clock = 4 × subcarrier.** 14.31818 MHz is four times the NTSC colour subcarrier (3.579545 MHz); a line is 910
  cycles (227.5 subcarrier periods, 63.556 µs).
- **Sync by the timer.** Timer1 in fast PWM mode 14 (TOP = ICR1 = 909) with OC1A (PD5) inverting makes the line
  sync with no cycle counting: low for 68 cycles (`SHORT_SYNC_DURATION` 67: 4.75 µs), or 421 cycles (29.4 µs, a
  *long sync*) for vertical sync. OCR1A is double buffered, so the interrupt sets the next line's pulse.
- **Simplified sync.** The blog's observations of a sync separator chip (LM1881): a long sync in the first half of
  a line marks an odd field, in the second half an even field; the equalizing pulses and the other serrations are
  ignored by TVs, so a field sync is a single long sync (see [`figures/`](figures)). `INTERLACED` (defined in the
  source and in the image) draws 525 lines: line 263 is a half line (ICR1 = 454) so the second field's long sync
  falls mid-line. Without it the firmware draws 263-line *fake-progressive* frames (one field type, 60 frames a
  second, better on CRTs; flat screen TVs' comb filters prefer interlaced).
- **Line interrupt from sleep.** OCR1B = 150 raises TIMER1_COMPB on every line; the main loop only executes
  `sleep` (idle), so the interrupt is always entered from sleep with the same latency (no jitter).
- **Pixels by pin direction.** PORTA is `0x0F`: the luma bits high, the colour bits low. A pixel is a write to
  DDRA, `(chroma << 4) | luma`: a luma bit that is an output adds its ladder leg; a colour bit that is an output
  (driven low) blocks its phase, an input lets it through. Lines 21–260 of each field are drawn: luma =
  (line >> 4) & 15, chroma 0–15 across the line, each step `_delay_us(1.5)` plus the loop (37 cycles, 2.58 µs in
  the emulator: 16 steps, 41.3 µs). Then DDRA = `0xE0`: the colour burst (one phase) stays on until the next line's
  picture, through the sync too, which the TV's filters ignore.
- **Colour from a ring counter.** PD7 holds the 74LS195's SHIFT/LD low for 10 ms to load 1100, then lets it shift at
  the crystal clock: four square waves 90° apart ([`figures/phases.png`](figures/phases.png)). Adding phases gives
  intermediate phases (0° + 90° gives 45°), each a hue; the sixteen DDRA high nibbles are the sixteen columns.
- **227.5 periods a line.** The subcarrier turns half a period from one line to the next, which puts the
  luma / chroma interference between the luma harmonics; the photos with 228 periods a line show the bands it
  avoids.

## Build (author's instructions)

Software: on Linux gcc-avr, binutils-avr, avr-libc, avrdude (Ubuntu:
`sudo apt-get update && sudo apt-get install gcc build-essential gcc-avr gdb-avr binutils-avr avr-libc avrdude`);
on Windows WinAVR; on Mac OS X CrossPack AVR.

1. Build the circuit in [`schematics/ntsc_mega16.png`](schematics/ntsc_mega16.png) (see the
   [board notes](../../hardware/avr-ntsc/README.md) for what it leaves out).
2. Load [`bin/NTSC_mega16.hex`](bin/NTSC_mega16.hex) into the ATmega16's flash.
3. Program the CKOPT fuse to enable the full-swing crystal oscillator (`make program` writes low fuse `FF`, high
   fuse `C9` and the flash with usbasp).
4. Connect the composite video cable to the TV (best viewed on a CRT TV): a colour palette should be visible (see
   [`photos/`](photos)).

After changing the source, run `make` in this folder to rebuild `bin/NTSC_mega16.hex`. The lab does not rebuild it:
it runs the released image.

## In the lab

- **MCU:** the emulator's ATmega16 profile (`web/src/avr-emulator/mcu.ts`): 8K words flash, 1K SRAM, 512-byte
  EEPROM, ports A–D, Timer1 fast PWM with double-buffered OCR1A / OCR1B, its compare and overflow interrupts
  (TIMSK / TIFR shared with Timer0), and SLEEP idle (the CPU halts, the timers run on, an interrupt wakes it 4
  cycles later). Timer2 is not modelled (unused).
- **Board:** `dac-avr-ntsc` turns PORTA / DDRA, OC1A and the ring counter into the video output (see the
  [board notes](../../hardware/avr-ntsc/README.md#in-the-lab)).
- **TV screen:** the NTSC driver's composite receiver: locked, interlaced, with the warning sign listing the
  simplified sync (one broad pulse per field, no equalizing pulses, the burst all line long).
- **Validation (emulator only):** the decoded palette matches the author's TV photos column by column (with the
  colour phases wired as built, see the board notes); the luma steps come out brighter than on the photographed
  TVs (no contrast or AGC adjustment in the lab's receiver). About 18 ms of emulation per 33 ms frame headless.

## Files

| File | Content |
|---|---|
| [`firmware.json`](firmware.json) | manifest for the lab ([schema](../firmware.schema.json)) |
| [`src/NTSC_mega16_Color_Palette.c`](src/NTSC_mega16_Color_Palette.c) | the C source (avr-gcc, `F_CPU` 14318180) |
| [`bin/NTSC_mega16.hex`](bin/NTSC_mega16.hex) | the released flash image the lab runs |
| [`Makefile`](Makefile) | build, fuses and avrdude programming |
| [`schematics/`](schematics) | the schematic (PNG, EPS) |
| [`figures/`](figures) | ring counter phases, simplified interlaced and fake-progressive sync (PNG, EPS) |
| [`photos/`](photos) | the board, the palette on CRT and flat screen TVs, 227.5 vs 228 periods per line |
| [`LICENSE`](LICENSE) | MIT, © 2014 Sagar G V |
