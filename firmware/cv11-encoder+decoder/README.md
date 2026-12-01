# Firmware – CV11

The firmware of the [CV11 board](../../hardware/cv11/README.md), kept only as its flash image: there is no
source. Manifest: [`firmware.json`](firmware.json) (board `cv11`, one AT90S1200 at 10 MHz).

> Not run or tested yet: nothing in this folder has been checked in the emulator or on hardware.

| File | What it is |
|---|---|
| [`CV11f.hex`](CV11f.hex) | Flash image, Intel HEX (357 of 512 words) |
| [`firmware.json`](firmware.json) | Manifest: board, MCU, clock, drivers, the ports it uses mapped to the CV11 board's signals |

## Manifest

| Program | Board | MCU, clock | Video / audio driver | Input → output | Flash / EEPROM |
|---|---|---|---|---|---|
| `cv11` (CV11) | [`cv11`](../../hardware/cv11/README.md) | AT90S1200, 10 MHz | `pal` / `spectralInversion` | `source` → `tv1` (screen *CV11*) | `CV11f.hex` (no source) / none (erased) |

Ports mapped to the board's signals: PB0 `syncComparatorPlus`, PB1 `syncComparatorMinus`, PB2 `audioInverted`,
PB3 `audioNormal`, PB4 `audioVolume`, PB6 `scartSwitch`, PD2 `muxA`, PD3 `muxB`, PD4 `muxC`, PD6 `clamp`.

## What the image does

Read from the instructions in the image (no disassembly listing kept here):

| | |
|---|---|
| Inputs | the analog comparator (`ACSR`: AIN0 / AIN1 on PB0 / PB1), Timer0 |
| Outputs | `DDRB = FC` (PB2–PB7), `DDRD = 7F` (PD0–PD6); whole-port writes to `PORTB` and `PORTD`, `PD6` set and cleared on its own |
| EEPROM | not used |
| Other | watchdog enabled, `GIMSK` / `TIMSK` set (interrupts) |

On the CV11 board those ports carry the audio switches (PB2–PB4), SCART switching (PB6), the 4051 select
(PD2–PD4) and the clamp switches (PD6): see [`board.json`](../../hardware/cv11/board.json). Because the program
writes whole ports, `firmware.json` maps every wired CV11 signal on them.

### Audio: spectral inversion

Read from the disassembled image, not run; this is what the manifest's audio driver `spectralInversion` models.

| | |
|---|---|
| State | `r29` holds the `PORTB` value; the reset routine writes `0x14` (VOL, PB4, and SOMI, PB2, on) |
| Coded mode | `r19` bit 4, set by the line logic (when the `r20` count reaches 5 with `r23` = `0x25`); it also clears VOL (PB4) and SOMI (PB2) |
| Switching | the Timer0 interrupt runs every 32 µs (half a line, Timer0 at the CPU clock, reload `0xC3` nominal); a bit of `r19` flips every half line and picks SOMI (PB2, inverted audio) or SOMN (PB3, normal audio) |
| Pulse | the chosen switch is closed by a `PORTB` write, then both are opened again at a fixed Timer0 count (`0xCD`–`0xD1`, fine-timed), so each half line takes one short sample |

The audio is sampled at 31.25 kHz with its sign flipped on every sample: that multiplies it by ±1 at the line
rate, which mirrors its spectrum around the line frequency, 15.625 kHz (frequency inversion: a tone at *f*
comes out at about 15.625 kHz − *f*). The LM358 on the board filters the result. The same switching scrambles
and descrambles, since inverting twice restores the original. The V5 and V6 boards have the same normal /
inverted audio switch on a 4053 ([V5 audio path](../../hardware/v5/README.md#audio-path)), so a V5 / V6 firmware
that toggles SOM_INV (PB5) every half line would use the same method.

There is no build: without a source, `CV11f.hex` is the firmware.
