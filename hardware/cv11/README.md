# Hardware – CV11 (2005)

A board for **Cabovisão**, a Portuguese cable TV operator of the time that scrambled the audio as well as the
video. A different design from the V41 family, with its own pin mapping: a fixed 10 MHz crystal (no VCXO, no clamp
output from the MCU), the 4051 selected from PD2–PD4 and audio switched by the MCU. V41 firmware does not run on
it; its own firmware is in [`firmware/cv11-encoder+decoder/`](../../firmware/cv11-encoder+decoder/README.md).
Board definition for the emulator: [`board.json`](board.json).

> Read from the schematic picture and the parts list, not measured on a real board. The schematic has no net
> names: the signals on the 4051 inputs are inferred from the circuit.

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
| Q9, Q14 BS170 | data window switches |
| Q10, Q11 | SCART switching |
| X1, X2 SCART, J1 power | connectors |

## MCU pins (IC3)

| Pin | Port | Net / part | Signal (`board.json`) |
|---|---|---|---|
| 12, 13 | PB0, PB1 | sync slicer (Q8, R6) / level divider tap | `syncComparatorPlus`, `syncComparatorMinus` |
| 14 | PB2 | SOMI | `audioInverted` |
| 15 | PB3 | SOMN | `audioNormal` |
| 16 | PB4 | VOL | `audioVolume` |
| 18 | PB6 | R5, Q10, Q11 | `scartSwitch` |
| 11 | PD6 | Q9 | `dataWindow` |
| 6, 7, 8 | PD2, PD3, PD4 | 4051 A, B, C | `muxA`, `muxB`, `muxC` |

PB5, PB7, PD0, PD1 and PD5 are not connected. 4051 inputs (inferred): X0 and X6 video (`00`, `18`), X1
inverted video (`04`), X4 black (`10`), X5 sync (`14`).

## Files

| File | Content |
|---|---|
| [`CV11.sch`](CV11.sch) | schematic, EAGLE 4 |
| [`CV11.brd`](CV11.brd), [`CV11a.brd`](CV11a.brd) | board layouts, EAGLE 4 |
| [`Lista de material.txt`](Lista%20de%20material.txt) | parts list |
| [`schematic.png`](schematic.png), [`pcb.png`](pcb.png) | pictures of the schematic and the layout |
| [`board.json`](board.json) | board definition for the hardware emulator ([schema](../board.schema.json)) |

![CV11 layout](pcb.png)
