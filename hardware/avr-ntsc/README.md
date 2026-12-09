# AVR NTSC board

Sagar G V's [ntsc-avr](https://github.com/s-gv/ntsc-avr) board (2014, described on his
[blog](http://sagargv.blogspot.com/2014/07/ntsc-demystified-color-demo-with.html)): an ATmega16 clocked at
14.31818 MHz, four times the NTSC colour subcarrier, that generates its own colour NTSC composite signal with a
handful of resistors, four diodes and a 74LS195 shift register. It has no video input, no multiplexer and no sound.
The firmware that runs on it is in [`firmware/avr-ntsc/`](../../firmware/avr-ntsc/README.md).

![The author's breadboard: the ATmega16, the 74LS195, the 14.318 MHz crystal and the resistor network](../../firmware/avr-ntsc/photos/board.JPG)

The board description below was read from the author's schematic
([`firmware/avr-ntsc/schematics/ntsc_mega16.png`](../../firmware/avr-ntsc/schematics/ntsc_mega16.png)), his
blog post and the TV photos in [`firmware/avr-ntsc/photos/`](../../firmware/avr-ntsc/photos). Nothing was
measured: the voltages are a model.

## Schematic

![ntsc-avr schematic: ATmega16, 74LS195 ring counter, 560R / 1N4148 colour phases, 330R R-2R luma ladder, 1K sync](../../firmware/avr-ntsc/schematics/ntsc_mega16.png)

Two things are not as drawn:

- **The 74LS195 clock pin is missing.** The project asks for the CKOPT fuse (full-swing crystal oscillator), which
  is needed to drive a logic input from XTAL2: the register is taken to be clocked by the 14.318 MHz oscillator,
  one shift per CPU cycle (inferred; readers of the blog asked the same).
- **The colour phases are wired the other way round.** Drawn, QA goes to PA7 and QD to PA4. With that wiring, the
  74LS195 shifting QA → QB → QC → QD (its datasheet, and the author's
  [`figures/phases.png`](../../firmware/avr-ntsc/figures/phases.png)) and the SMPTE 170M colour phases, six of the
  sixteen palette columns would show the complementary hue of the author's photos; QA on PA4 … QD on PA7 matches
  all of them, so the board is described as built (inferred from the photos).

## Parts

| Part | Use |
|---|---|
| ATmega16 (DIP-40) | the whole picture: sync, luma, colour selection |
| 14.31818 MHz crystal, 2 × 22 pF | CPU clock = 4 × the NTSC colour subcarrier (3.579545 MHz); also the 74LS195 clock |
| 74LS195 | 4-bit shift register wired as a ring counter: J and /K from QD, parallel inputs A B C D = 1 1 0 0 (loaded while SHIFT/LD is low) |
| 4 × 560R, 4 × 1N4148 | one per ring output QA–QD: 560R to a node with a PA pin, then the diode into the video output |
| 330R × 13 | the 4-bit R-2R luma ladder (R = 330R, 2R = two in series: four legs, three between the nodes, one to GND) |
| 1K | OC1A (PD5) into the video output: the sync |
| 10K | reset pull-up |
| ISP header | MOSI, MISO, SCK, RESET, GND to the programmer |

The schematic names the crystal pins XTAL0 / XTAL1 (the datasheet's XTAL1 / XTAL2). Fuses (`Makefile`): low `FF`
(external crystal), high `C9` (CKOPT programmed: full-swing oscillator, JTAG off).

## MCU pins

| Pin | Port | `board.json` signal | Use |
|---|---|---|---|
| 40 | PA0 | `lumaDac0` | luma bit 0 (LSB): 2 × 330R into the ladder's first node (2 × 330R to GND) |
| 39 | PA1 | `lumaDac1` | luma bit 1: 2 × 330R into the ladder (330R between the nodes) |
| 38 | PA2 | `lumaDac2` | luma bit 2 |
| 37 | PA3 | `lumaDac3` | luma bit 3 (MSB): 2 × 330R into the ladder's last node, the video output |
| 36 | PA4 | `chromaGateA` | colour gate of QA (the burst phase); the schematic draws QD |
| 35 | PA5 | `chromaGateB` | colour gate of QB; the schematic draws QC |
| 34 | PA6 | `chromaGateC` | colour gate of QC; the schematic draws QB |
| 33 | PA7 | `chromaGateD` | colour gate of QD; the schematic draws QA |
| 19 | PD5 | `syncPwm` | OC1A (Timer1 fast PWM, TOP = ICR1) through 1K into the output: low = sync |
| 21 | PD7 | `ringLoad` | 74LS195 SHIFT/LD: low loads 1100, high shifts |
| 13 | XTAL1 | `crystalIn` | 14.318 MHz crystal |
| 12 | XTAL2 | `crystalOut` | 14.318 MHz crystal; full-swing output, the 74LS195 clock (inferred) |

The other pins are not wired (the firmware makes them outputs).

## Video output

Everything is summed into the video RCA by resistors and loaded by the TV's 75R:

- **Luma.** The firmware keeps PORTA0–3 high and switches DDRA0–3: a 1 bit drives its leg at 5 V, a 0 bit leaves it
  an input (its pull-up on), not at 0 V, so the ladder is not a plain R-2R DAC.
- **Sync.** Timer1 runs in fast PWM mode 14, TOP = ICR1 = 909 (910 cycles = one line, 63.556 µs) with OC1A
  inverting: low from the line start for OCR1A + 1 cycles (68: 4.75 µs; 421: 29.4 µs on the field sync lines).
- **Colour.** The ring counter turns 1100 round once every four clocks: QA–QD are 3.58 MHz square waves 90° apart, QB
  one clock after QA. A 560R / diode node whose PA pin is driven low passes nothing; left an input (PORTA4–7 are
  0, the firmware switches DDRA4–7) its phase goes through the diode into the output while it is high. The DDRA high
  nibble is the colour: its 0 bits are the phases added. 0xE (QA alone) is the burst, left on all the time, also
  during the sync; 0x0 (all four) adds a constant (two outputs are always high): no colour, a brighter picture.

Output levels of the model (75R load; colour phases: the four ring states, mean):

| Line part | DDRA | Output |
|---|---|---|
| sync, burst on | `0xE0` | 0.03 / 0.31 V (mean 0.17 V) |
| blanking, burst on | `0xE0` | 0.35 / 0.60 V (mean 0.48 V) |
| luma 1 / 4 / 8 / 12 / 15, no colour | `0xF1` … `0xFF` | 0.46 / 0.60 / 0.76 / 0.97 / 1.08 V |
| luma 8, QA alone (burst phase) | `0xE8` | 0.76 / 0.95 V |
| luma 8, all four phases | `0x08` | 1.11 V (DC) |

Sync to blanking is about 0.31 V (NTSC: 0.286 V) and full luma about 0.6 V above blanking (white: 0.714 V); the
colour carrier rides on the sync and the whole blanking, which the TV's chroma trap and sync separator ignore.

## In the lab

`board.json` names the drivers that model these circuits:

- `boardDriver`: `dac-avr-ntsc` (`web/src/drivers/board/dacAvrNtsc.ts`): the luma ladder, the sync resistor and the
  four diode-gated ring phases, solved as a network (AVR pins 5 V / 0 V through 25R, pull-ups 35K, 74LS195 outputs
  3.4 V, 1N4148 as a diode equation) for each state of the PORTA / DDRA bits, OC1A and the ring. Its output is a
  *level wave*: the four voltages of the ring's states, one CPU cycle each from the cycle PD7 went high (a DC level
  while the ring is not shifting or no phase is on). Port and DDR writes and every OC1A edge are recorded. The
  board generates its whole composite: it takes no video input.
- `videoDriver`: `ntsc`: the TV screen decodes the composite as a colour NTSC TV does, sampled at 4 × the
  subcarrier on the board's clock; its sync separator slices after a chroma trap, half the sync depth above the
  sync tip (the burst on the sync lifts the tip), and takes the board's single 29.4 µs broad pulse per field as the
  field sync (the warning sign lists what departs from the standard: one broad pulse, no equalizing pulses, the
  burst all line long).
- `audioDriver`: `none`.

## Files

| File | Content |
|---|---|
| [`board.json`](board.json) | board definition for the lab ([schema](../board.schema.json)) |
| [`firmware/avr-ntsc/schematics/`](../../firmware/avr-ntsc/schematics/ntsc_mega16.png) | the author's schematic (PNG, EPS) |
| [`firmware/avr-ntsc/photos/`](../../firmware/avr-ntsc/photos) | the author's board and TV photos |
| [`firmware/avr-ntsc/figures/`](../../firmware/avr-ntsc/figures/phases.png) | the author's ring counter phases and simplified sync figures |
