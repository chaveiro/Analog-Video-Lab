# Firmware – CV11

The firmware of the [CV11 board](../../hardware/cv11/README.md), kept only as its flash image: there is no
source. Manifest: [`firmware.json`](firmware.json) (board `cv11`, one AT90S1200 at 10 MHz).

> Not run or tested yet: nothing in this folder has been checked in the emulator or on hardware.

| File | What it is |
|---|---|
| [`CV11f.hex`](CV11f.hex) | Flash image, Intel HEX (357 of 512 words) |
| [`firmware.json`](firmware.json) | Manifest: board, MCU, clock, the ports it uses mapped to the CV11 board's signals |

## What the image does

Read from the instructions in the image (no disassembly listing kept here):

| | |
|---|---|
| Inputs | the analog comparator (`ACSR`: AIN0 / AIN1 on PB0 / PB1), Timer0 |
| Outputs | `DDRB = FC` (PB2–PB7), `DDRD = 7F` (PD0–PD6); whole-port writes to `PORTB` and `PORTD`, `PD6` set and cleared on its own |
| EEPROM | not used |
| Other | watchdog enabled, `GIMSK` / `TIMSK` set (interrupts) |

On the CV11 board those ports carry the audio switches (PB2–PB4), SCART switching (PB6), the 4051 select
(PD2–PD4) and the data window (PD6): see [`board.json`](../../hardware/cv11/board.json). Because the program
writes whole ports, `firmware.json` maps every wired CV11 signal on them.

There is no build: without a source, `CV11f.hex` is the firmware.
