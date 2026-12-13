# Hardware

Boards the firmware runs on. One folder per board, each with a `README.md` (the board's notes: parts, MCU pins,
files), its design files and a `board.json` for the hardware emulator ([schema](board.schema.json)): every wired
MCU pin (physical pin, port, logical signal, direction, description), the video connections and the 4051 analog
multiplexer (select pins and the signal and code of each input) when the board has one, and the drivers that model
the board's circuits (`boardDriver`: `mux-4051` on the 4051 boards, `dac-phasor` on the Phasor, `dac-avr-ntsc` on the AVR NTSC,
`dac-avga` on AVGA, `resistor-sum` on the AVR TV Game;
`videoDriver`: `pal`, `ntsc` on the AVR NTSC, `avga` on AVGA; `audioDriver`: `spectralInversion-cv11` on the CV11, `spectralInversion-v6` on the V5 / V6,
`r2rDac-phasor` on the Phasor, the AVR TV Game (its added 5-bit DAC) and AVGA (the Timer2 OC2B square wave on PD3), `none` on the V41 and AVR NTSC; `keymapDriver`: `buttons-to-gnd` on
the AVR TV Game and AVGA, whose buttons the keyboard plays, `none` (the default) elsewhere). Firmware manifests (`firmware/*/firmware.json`)
name the board of each program (`"board": "v41"`) and map the ports they use to its signal names; the MCU model and clock
come from the firmware.

The lab loads every `board.json` at build time and has no code for a particular board: a new board folder runs
with no code change when its drivers and signals are among the lab's
[supported configurations](../web/README.md#supported-configurations); a new kind of output stage or sound circuit
needs a new (generic) driver in `web/src/`.

| Folder | Board | Content |
|---|---|---|
| [`v41/`](v41/README.md) | V41 / TVRabo, *Multiplatform CVBS Processor* (2003), the original, by Gremlins, for TV Cabo: AT90S1200 + 4051, VCXO; runs the V41 encoder and decoder | notes, photo, schematic picture, EAGLE schematic and layout, [`board.json`](v41/board.json) |
| [`v5/`](v5/README.md) | V5, *Multiplat AV processor* (2006), by Casainho, for Cabovisão and TV Cabo: V41-compatible (same port functions, V41 firmware runs unchanged) plus audio switching (4053) and LM393 sync line / white level comparators | notes, EAGLE schematic and layout, parts list, schematic and PCB pictures, [`board.json`](v5/board.json) |
| [`v6/`](v6/README.md) | V6, revision of the V5 by Casainho (Cabovisão and TV Cabo): same MCU wiring, solder jumpers SJ2–SJ5 to bypass the L1–L4 filters | notes, EAGLE schematic, schematic picture, [`board.json`](v6/board.json) |
| [`cv11/`](cv11/README.md) | CV11 (2005), for Cabovisão, probably by Gremlins (not confirmed): a different design: fixed crystal (no VCXO), 4051 on PD2–PD4, MCU-switched audio (VOL, SOMN, SOMI); runs its own firmware | notes, EAGLE schematic and two layouts, parts list (*Lista de material*), schematic and PCB pictures, [`board.json`](cv11/board.json) |
| [`phasor/`](phasor/README.md) | Phasor (2010), Linus Åkesson's demo board: ATmega88 at 17.73447 MHz, no video input, no mux: two PORTD nibble DACs alternated by Timer1 make a colour PAL signal, a 6-bit PORTC DAC the sound | notes, board photo, schematic redrawn with IEC symbols (the author's ASCII schematic and layout are in [`firmware/phasor/schematics/`](../firmware/phasor/schematics/schematic.txt)), [`board.json`](phasor/board.json) |
| [`avr-ntsc/`](avr-ntsc/README.md) | AVR NTSC (2014), Sagar G V's ntsc-avr board: ATmega16 at 14.31818 MHz, no video input, no mux, no sound: a 74LS195 ring counter's four subcarrier phases gated by PORTA directions, an R-2R luma ladder and the OC1A sync summed into a colour NTSC signal | notes, [`board.json`](avr-ntsc/board.json) (the author's schematic, figures and photos are in [`firmware/avr-ntsc/`](../firmware/avr-ntsc/README.md)) |
| [`avr-tv-game/`](avr-tv-game/README.md) | AVR TV Game (2009), Ben Ryves's Tetris and Snake board: ATmega168 at 20 MHz, no video input, no mux: the PD7 picture and PB0 sync pins summed through 450R / 900R into a monochrome PAL signal; six joypad buttons to GND on PC0–PC5; a 5-bit R-2R sound DAC on PB1–PB5 through 10 µF (added for Tetris with music, silent with the original firmware) | notes, full schematic with the sound DAC ([PNG](avr-tv-game/schematic.png), [SVG](avr-tv-game/schematic.svg)), [`board.json`](avr-tv-game/board.json) (the author's circuit is in [`firmware/avr-tv-game/src/`](../firmware/avr-tv-game/src/circuit.gif)) |
| [`avga/`](avga/README.md) | AVGA RGB: ATmega168 4-bit RGBI resistor DAC and sync to an RGB/SCART monitor; the generic monitor recovers PAL-like or VGA-like timing instead of treating RGB as composite | notes, [`board.json`](avga/board.json), based on [`avga.png`](../firmware/avga/AVGA/avga.png) |

The V5, V6, CV11, Phasor, AVR NTSC, AVR TV Game and AVGA `board.json` files were read from schematics, not measured (the AVR NTSC's colour phase wiring from the author's TV photos: the schematic draws it the other way round). The AVGA button inputs and extra PB1 sync connection are inferred from firmware, not present in the supplied schematic. V5 and V6 keep the
V41 signal names on the same ports, except the 4051 select lines: they run in reverse order (PD5 drives A, named
`muxA`; PD3 drives C, `muxC`) with the inputs placed so the mux codes are the same as on the V41; their second MCU footprint IC8_V6, wired differently for a V6 Cabovisão firmware (it existed but is lost), is not described. The CV11 schematic has no net
names: its signals are traced through the circuit.
