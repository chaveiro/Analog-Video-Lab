# Hardware – CV11 (2005)

A board for **Cabovisão**, a Portuguese cable TV operator of the time that scrambled the audio as well as the
video. A different design from the V41 family, with its own pin mapping: a fixed 10 MHz crystal (no VCXO), the
clamp switches on PD6, the 4051 selected from PD2–PD4 and audio switched by the MCU. V41 firmware does not run on
it; its own firmware is in [`firmware/cv11-encoder+decoder/`](../../firmware/cv11-encoder+decoder/README.md).
Board definition for the emulator: [`board.json`](board.json).

> Read from the schematic picture and the parts list, not measured on a real board. The schematic has no net
> names: the signals are traced through the circuit.

![CV11 schematic](schematic.png)

## Main parts

From the parts list (*Lista de material*):

| Part | Function |
|---|---|
| IC3 AT90S1200P, XT1 10 MHz | the MCU, fixed crystal (C11 / C12 68 pF) |
| IC2 4051 | video multiplexer |
| IC1 4066 | analog switches (video and audio paths) |
| IC5 4053 | audio switching |
| IC4 LM358 | audio amplifier |
| Q9, Q14 BS170 | clamp switches (with IC1D) |
| Q10, Q11 | SCART switching |
| X1, X2 SCART, J1 power | connectors |

## MCU pins (IC3)

| Pin | Port | Net / part | Signal (`board.json`) |
|---|---|---|---|
| 12, 13 | PB0, PB1 | AIN0 from the sync slicer (Q8 2N3906, R6 10K) / AIN1 from the R23 / R24 tap of the level divider | `syncComparatorPlus`, `syncComparatorMinus` |
| 14 | PB2 | SOMI (inverted audio path) | `audioInverted` |
| 15 | PB3 | SOMN (normal audio path) | `audioNormal` |
| 16 | PB4 | VOL (audio volume) | `audioVolume` |
| 18 | PB6 | R5, Q10, Q11 (SCART switching) | `scartSwitch` |
| 11 | PD6 | IC1D, Q9, Q14 (clamp) | `clamp` |
| 6, 7, 8 | PD2, PD3, PD4 | 4051 A, B, C | `muxA`, `muxB`, `muxC` |
| 4, 5 | XTAL2, XTAL1 | 10 MHz crystal XT1, C11 / C12 68 pF (fixed, no VCXO) | `crystalOut`, `crystalIn` |

PB5, PB7, PD0, PD1 and PD5 are not connected. PD6 closes the clamp switches: IC1D and Q9 tie the two video
lines to the black level, Q14 ties the inverted video to the white level held by the Q12 / Q13 peak detector on
C3; the white level is a clamp level, not a 4051 input.

## Connections

| | Input | Output |
|---|---|---|
| Video | SCART (CVBS in) | SCART (4051 output) |
| Audio | SCART (audio in) | SCART (4066 / LM358 audio path output) |

The firmware scrambles / descrambles the audio by spectral inversion: SOMI (inverted) and SOMN (normal) are
closed alternately every half line, see the [CV11 firmware audio notes](../../firmware/cv11-encoder+decoder/README.md#audio-spectral-inversion).

## 4051 inputs

| Input | Code (PD4..PD2) | Signal (`board.json`) | Description |
|---|---|---|---|
| X0 | `0x00` | `video` | C9 output: video, clamped to black by IC1D; also wired to X6 |
| X1 | `0x04` | `invertedVideo` | C7 output: inverted video, clamped to the white level by Q14 |
| X4 | `0x10` | `black` | R24 / R25 tap of the R23–R24–R25–R17 divider: black level (also the clamp level of IC1D / Q9) |
| X5 | `0x14` | `sync` | R25 / R17 tap, the lowest divider level: sync |
| X6 | `0x18` | `video` | same net as X0 |

X2, X3 and X7 are open, INH is grounded. There is no inverted burst input.

## Files

| File | Content |
|---|---|
| [`CV11.sch`](CV11.sch) | schematic, EAGLE 4 |
| [`CV11.brd`](CV11.brd), [`CV11a.brd`](CV11a.brd) | board layouts, EAGLE 4 |
| [`Lista de material.txt`](Lista%20de%20material.txt) | parts list |
| [`schematic.png`](schematic.png), [`pcb.png`](pcb.png) | pictures of the schematic and the layout |
| [`board.json`](board.json) | board definition for the hardware emulator ([schema](../board.schema.json)) |

![CV11 layout](pcb.png)
