# Hardware – V5 (Multiplat AV processor, 2006)

A redesign of the [V41](../v41/README.md) for **Cabovisão**, a Portuguese cable TV operator of the time that
scrambled the audio as well as the video, hence the audio processing added here; it uses surface-mount parts. The MCU keeps the V41
port functions, so V41 firmware (encoder, decoder, overlay) runs on it unchanged; the extra MCU pins switch the
audio and read two comparators. Board definition for the emulator: [`board.json`](board.json).

> Read from the schematic picture and the parts list, not measured on a real board.

![V5 schematic](schematic-v5.png)

## Main parts

From the parts list (exported 13-11-2006):

| Part | Function |
|---|---|
| IC3 AT90S1200P | the MCU (V41 pin functions, see below) |
| IC8_V6 AT90S1200P | second MCU footprint with another pin mapping (for V6-type firmware); not described in `board.json` |
| IC2 CD74HC4051M | video multiplexer |
| IC1 MC74HC4066 | analog switches |
| IC7 CD74HC4053M | audio switching (SOM_INV, SOM_DIR) |
| IC6 LM358D | audio amplifier |
| IC8 LM393D | comparators: sync line (SYNC_LN) and white level (BRANCO) |
| X1, X2 SCART, X3 power jack, SV1 10-pin header, SJ1 jumper | connectors |

## MCU pins (IC3)

| Pin | Port | Net | Signal (`board.json`) |
|---|---|---|---|
| 12, 13 | PB0, PB1 | V_NORM2, PB1 | `syncComparatorPlus`, `syncComparatorMinus` |
| 14 | PB2 | LEIT_DADOS | `dataWindow` |
| 15 | PB3 | VCO | `vcxoPull` |
| 16 | PB4 | CLAMP_CONTROL | `clamp` |
| 17 | PB5 | SOM_INV | `audioInvert` |
| 18 | PB6 | SCART_ACTIV | `scartSwitch` |
| 19 | PB7 | PB7 (to SV1) | `vcxoLocked` |
| 7, 8, 9 | PD3, PD4, PD5 | SEL3, SEL2, SEL1 | `muxA`, `muxB`, `muxC` |
| 6 | PD2 | SYNC_LN | `syncLine` |
| 3 | PD1 | BRANCO | `whiteLevel` |
| 2 | PD0 | SOM_DIR | `audioDirect` |

The 4051 select lines are wired in reverse order (SEL1 = PD5 on A, SEL3 = PD3 on C) and the inputs are placed
so that the V41 mux codes select the same signals: X0 V_NORM1 (video, `00`), X1 V_INV1 (inverted video, `20`),
X2 C_BURST_INV (inverted burst, `10`), X4 BLACK (`08`), X5 SYNC (`28`).

## Files

| File | Content |
|---|---|
| [`Multiplat AV processor2006.sch`](Multiplat%20AV%20processor2006.sch) | schematic, EAGLE 4 |
| [`Multiplat AV processor2006.brd`](Multiplat%20AV%20processor2006.brd) | board layout, EAGLE 4 |
| [`Multiplat AV processor2006.txt`](Multiplat%20AV%20processor2006.txt) | parts list |
| [`schematic-v5.png`](schematic-v5.png), [`pcb-v5.png`](pcb-v5.png) | pictures of the schematic and the layout |
| [`board.json`](board.json) | board definition for the hardware emulator ([schema](../board.schema.json)) |

![V5 layout](pcb-v5.png)
