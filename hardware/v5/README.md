# Hardware – V5 (Multiplat AV processor, 2006)

A redesign of the [V41](../v41/README.md) for **Cabovisão** and **TV Cabo**, Portuguese cable TV operators of the
time; Cabovisão scrambled the audio as well as the video, hence the audio processing added here; it uses surface-mount parts. Original design by **Casainho**. The MCU keeps the V41
port functions, so V41 firmware (encoder, decoder) runs on it unchanged; the extra MCU pins switch the
audio and read two comparators. Board definition for the emulator: [`board.json`](board.json) (video driver `pal`,
audio driver `spectralInversion-v6`).

> Read from the schematic picture and the parts list, not measured on a real board.

![V5 schematic](schematic-v5.png)

## Main parts

From the parts list (exported 13-11-2006):

| Part | Function |
|---|---|
| IC3 AT90S1200P | the MCU (V41 pin functions, see below) |
| IC8_V6 AT90S1200P | second MCU footprint with another pin mapping, for a V6 Cabovisão firmware (it existed but is lost); not described in `board.json` |
| IC2 CD74HC4051M | video multiplexer |
| IC1 MC74HC4066 | analog switches |
| IC7 CD74HC4053M | audio switching (SOM_INV, SOM_DIR) |
| IC6 LM358D | audio amplifier |
| IC8 LM393D | comparators: sync line (SYNC_LN) and white level (BRANCO) |
| X1, X2 SCART, X3 power jack, SV1 10-pin header, SJ1 jumper | connectors |

## MCU pins (IC3)

| Pin | Port | Net | Signal (`board.json`) |
|---|---|---|---|
| 12, 13 | PB0, PB1 | V_NORM2 (AIN0, video for the sync slicer), PB1 (AIN1: R3000 3K3 to LEIT_DADOS, R24 680R to BLACK) | `syncComparatorPlus`, `syncComparatorMinus` |
| 14 | PB2 | LEIT_DADOS (data read window) | `dataWindow` |
| 15 | PB3 | VCO (pulls the crystal up / down) | `vcxoPull` |
| 16 | PB4 | CLAMP_CONTROL (4066 clamp pulse in the back porch) | `clamp` |
| 17 | PB5 | SOM_INV (4053 audio inversion select; also R320 into the 4051 X3 DAC) | `audioInvert` |
| 18 | PB6 | SCART_ACTIV | `scartSwitch` |
| 19 | PB7 | PB7 (to SV1, the V41 firmware's VCXO-locked output; also R310 into the 4051 X3 DAC) | `vcxoLocked` |
| 7, 8, 9 | PD3, PD4, PD5 | SEL3, SEL2, SEL1 (4051 C, B, A) | `muxC`, `muxB`, `muxA` |
| 6 | PD2 | SYNC_LN (LM393 sync comparator, INT0) | `syncLine` |
| 3 | PD1 | BRANCO (LM393 white level comparator) | `whiteLevel` |
| 2 | PD0 | SOM_DIR (4053 direct audio select) | `audioDirect` |
| 4, 5 | XTAL2, XTAL1 | crystal (VCXO) | `crystalOut`, `crystalIn` |

## Connections

| | Input | Output |
|---|---|---|
| Video | SCART (CVBS in) | SCART (4051 output) |
| Audio | SCART (audio in) | SCART (4053 audio switch output) |

## 4051 inputs

The select lines are wired in reverse order compared with the V41 (SEL1 = PD5 on A, SEL3 = PD3 on C; `board.json`
names them after the 4051 pin they drive: PD5 `muxA`, PD3 `muxC`) and the inputs are placed so that the V41 mux
codes select the same signals. V41 firmware therefore drives the same inputs, and the lab's pin check accepts its
PD3 `muxA` / PD5 `muxC` as mux select lines with the same codes:

| Input | Code (PD5..PD3) | Net | Signal (`board.json`) | Description |
|---|---|---|---|---|
| X0 | `0x00` | V_NORM1 | `video` | video as received, clamped to BLACK by IC1C / L3 |
| X1 | `0x20` | V_INV1 | `invertedVideo` | inverted video, clamped to WHITE by IC1B / L1 |
| X2 | `0x10` | C_BURST_INV | `invertedBurst` | inverted burst, clamped to BLACK by IC1A / L2 |
| X3 | `0x30` | – | `levelDac` | 2-bit resistor DAC: PB5 through R320 1k2 and PB7 through R310 560R into R340 100R to GND (about 0.33 / 0.71 / 1.04 V with 5 V outputs; board.json `dac`: bits `audioInvert`, `vcxoLocked` → 0 / 0.33 / 0.71 / 1.04 V, the levels the lab's video driver outputs); the V41 firmware never selects it |
| X4 | `0x08` | BLACK | `black` | black level, R23 / R25 tap (also the clamp level) |
| X5 | `0x28` | SYNC | `sync` | sync level, R25 / R17 tap |

X6 and X7 are open, INH is grounded. The 4066 (IC1, switched by CLAMP_CONTROL) clamps V_NORM1, V_NORM2 and
C_BURST_INV to BLACK and V_INV1 to WHITE, the level held by the Q12 / Q13 peak detector on C3 (fed from
V_NORM2 through R11); WHITE is a clamp level, not a 4051 input.

## Audio path

The SCART audio input (AIL+MONO, through C21 47 µF) is SOM_CODIF. IC6A (LM358, R41 / R40 47K) makes an
inverted copy of it. The 4053 (IC7) then:

| Section | Select | Input 0 | Input 1 | Output |
|---|---|---|---|---|
| X | A = SOM_INV (PB5) | SOM_CODIF (normal audio) | IC6A output (inverted audio) | to the filter and IC6B |
| Y | B = SOM_DIR (PD0) | AIL+MONO (direct) | SOM_OUT | AOL+MONO (SCART left / mono out) |
| Z | C = SOM_DIR (PD0) | AIR (direct) | SOM_OUT | AOR (SCART right out) |

The X output goes through an RC low-pass (R39 3.3K, C23 5.6 nF, R37 / R3500 10K, C22 10 nF) into IC6B
(LM358, R33 24K / R34 1K) and out through R30 / C18 and R31 / C19 as SOM_OUT. INH is grounded; R45
(marked *Retirar*, remove) pulls SOM_DIR down, so the direct audio passes when the MCU does not drive it.

This is the same method as the [CV11](../cv11/README.md) firmware: switching the audio between its normal and
inverted copy every half line (32 µs) multiplies it by a ±1 square wave at the line rate, which mirrors the
spectrum around 15.625 kHz (frequency inversion); the low-pass removes the products above the audio band, and
the same switching restores the original. With their Cabovisão firmware the V5 and V6 did handle the audio this
way, like the CV11 (same operator); that firmware existed but is lost, so it is not kept here or tested in the lab.
The lab's `spectralInversion-v6` audio driver (named in this board's `board.json`) reads the V5 / V6 controls (`audioInvert` PB5, `audioDirect`
PD0), so such a firmware would play through the same audio path. The V41 firmware holds PB5 low
(normal audio, never inverted) and leaves PD0 an input, so R45 decides the output: direct audio on the V5,
the filtered normal audio (SOM_OUT) on the V6.

## Files

| File | Content |
|---|---|
| [`Multiplat AV processor2006.sch`](Multiplat%20AV%20processor2006.sch) | schematic, EAGLE 4 |
| [`Multiplat AV processor2006.brd`](Multiplat%20AV%20processor2006.brd) | board layout, EAGLE 4 |
| [`Multiplat AV processor2006.txt`](Multiplat%20AV%20processor2006.txt) | parts list |
| [`schematic-v5.png`](schematic-v5.png), [`pcb-v5.png`](pcb-v5.png) | pictures of the schematic and the layout |
| [`board.json`](board.json) | board definition for the hardware emulator ([schema](../board.schema.json)) |

![V5 layout](pcb-v5.png)
