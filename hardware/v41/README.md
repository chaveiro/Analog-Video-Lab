# Hardware – V41 / TVRabo board

The box that ran both firmwares: one small board with two SCART connectors, an **AT90S1200**
microcontroller and a **4051** analog multiplexer that picks, many times per line, which version of
the signal goes to the TV. Known in Portugal as *Processador de Vídeo Multifunções*, *Dejav* and
*Box TVRabo*. Made for **TV Cabo**, a Portuguese cable TV operator of the time. Original design by **Gremlins**
(Luis), also the author of its [decoder firmware](../../firmware/v41-encoder+decoder/README.md).

![The assembled board: SCART X1 (in) and X2 (out), the 20-pin socket of the AT90S1200, the regulators and the 10 MHz crystal](pcb.jpg)

> These notes were written from the firmware and the pictures, **not measured on a real board**.
> Verify against your copy before powering anything.

## Schematic

Original schematic, title *V41*, dated 19-03-2003. Click to open it full size.

![V41 schematic](schematic_v41.jpg)

## Blocks

Read from the schematic; the roles of the analog parts are inferred.

| Block | Parts | Function |
|---|---|---|
| Power | J1 (12 V), 7805 → VCC 5 V, 7809 → VDD 9 V, C5/C6 | logic and analog supplies |
| Input | X1 SCART, video in on **pin 20** | the composite video (CVBS) to process |
| Video buffer | Q1–Q4, R8–R15, C7–C10 | buffers the input and provides the normal and the inverted copy of the video |
| Sync slicer | Q12, Q13, R11, R16, R18, C14 | sync separator feeding the comparator inputs AIN0/AIN1 (PB0/PB1) |
| Level references | R23–R25, R17, C3, C4, C16 | divider with fixed DC levels (black, sync) for the 4051 |
| Switches | IC1 4066 (A–D), L1–L4 150 µH | analog switches and filters in the video and burst paths |
| Multiplexer | IC2 4051, select A/B/C = PD3/PD4/PD5 | picks normal / inverted video, inverted burst, black or sync level |
| Output | Q5–Q7, R26–R29 (68 Ω) | output stage to X2 SCART, towards the TV |
| Clock (VCXO) | XT1 10 MHz, trimmer C1 3–33 pF, C11/C12, R19/R20, D2 | crystal pulled by PB3 so the CPU follows the line sync |
| SCART switching | Q10, Q11, R1–R5, D1 | driven by PB6 when a coded signal is decoded |
| Data window | Q8, Q9 (BS170), R6 | switched by PB2 while the decoder reads the data line |
| CPU | IC3 AT90S1200P | runs the encoder or the decoder firmware |

## Microcontroller pins

| Pin | Port | Use (from the firmware) | Signal (`board.json`) |
|---|---|---|---|
| 12, 13 | PB0, PB1 (AIN0, AIN1) | comparator – sync slicer (Q12, Q13); `ACSR` bit 5 = 0 means sync level | `syncComparatorPlus`, `syncComparatorMinus` |
| 14 | PB2 | data window switch (Q8, Q9 BS170): high while the decoder samples the data bits – a good scope trigger | `dataWindow` |
| 15 | PB3 | VCXO pull (frequency up / down, through C11, C12, R19, R20, D2) | `vcxoPull` |
| 16 | PB4 | clamp pulse in the back porch | `clamp` |
| 18 | PB6 | SCART switching (Q10, Q11) | `scartSwitch` |
| 19 | PB7 | VCXO locked indicator | `vcxoLocked` |
| 7, 8, 9 | PD3, PD4, PD5 | 4051 select A, B, C | `muxA`, `muxB`, `muxC` |
| 4, 5 | XTAL2, XTAL1 | 10 MHz crystal XT1 (VCXO), trimmer C1 3–33 pF | `crystalOut`, `crystalIn` |

Video: in on X1 SCART pin 20 (CVBS), out on X2 SCART (the 4051 output). No audio path.

### 4051 inputs

| Input | Code (PD5..PD3) | Signal (`board.json`) | Description |
|---|---|---|---|
| X0 | `0x00` | `video` | video as received (normal video, normal burst) |
| X1 | `0x08` | `black` | black level (R23–R25, R17 divider) |
| X2 | `0x10` | `invertedBurst` | inverted burst |
| X4 | `0x20` | `invertedVideo` | inverted video |
| X5 | `0x28` | `sync` | sync level |

## Encoder and decoder on the same board

The encoder uses the same board: same pins, same 4051 codes. It drives the 4051 from a *clean* input
instead of a coded one. Whether the analog path (levels, the L1–L4 filters) gives clean data-bit levels at
the decoder's slicer is the main open hardware question – see the bring-up steps in
[bring-up and calibration](../../firmware/v41-encoder+decoder/README.md#bring-up-and-calibration). How the two programs work is explained in the
[firmware notes](../../firmware/v41-encoder+decoder/README.md); the signal they exchange in the [protocol notes](../../firmware/v41-encoder+decoder/PROTOCOL.md).

## Board definition

[`board.json`](board.json) describes this board for the hardware emulator ([schema](../board.schema.json)):
every wired MCU pin (physical pin, port, logical signal, direction, description), the video connections,
the 4051 inputs and the drivers (`videoDriver` `pal`, `audioDriver` `none`: no audio switching). A firmware manifest (`firmware/*/firmware.json`) names the board each program runs on (`"board": "v41"`)
and maps the ports it uses to these signal names; the MCU model and clock come from the firmware. The later
[V5](../v5/README.md) and [V6](../v6/README.md) boards keep these port functions, so V41 firmware runs on them
too; the [CV11](../cv11/README.md) is a different design. All boards: [hardware index](../README.md).

## Design files

| File | Content |
|---|---|
| [`Multiplatform CVBS Processor.sch`](Multiplatform%20CVBS%20Processor.sch) | schematic, EAGLE format |
| [`Multiplatform CVBS Processor.brd`](Multiplatform%20CVBS%20Processor.brd) | board layout, EAGLE format (parts list: 4051, 4066, BS170, crystal) |
| [`Multiplatform CVBS Processor.gif`](Multiplatform%20CVBS%20Processor.gif) | picture of the layout, below |
| [`schematic_v41.jpg`](schematic_v41.jpg) | the schematic above |
| [`pcb.jpg`](pcb.jpg) | photo of an assembled board, above |
| [`board.json`](board.json) | board definition for the hardware emulator |

![Board layout of the Multiplatform CVBS Processor (EAGLE)](Multiplatform%20CVBS%20Processor.gif)
