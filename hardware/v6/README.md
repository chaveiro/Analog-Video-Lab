# Hardware – V6 (Multiplat AV processor, revision of the V5)

The V6 revision of the [V5](../v5/README.md), also for **Cabovisão** and **TV Cabo** (video scrambling, and audio scrambling on Cabovisão): the same MCU wiring (V41 port functions, so V41 firmware runs
unchanged, plus audio switching and the LM393 sync line / white level comparators). Board definition for the
emulator: [`board.json`](board.json).

> Read from the schematic picture, not measured on a real board. Only the schematic is here (no layout or
> parts list).

![V6 schematic](schematic-v6.png)

## Changes from the V5

| | |
|---|---|
| Filters | solder jumpers SJ2–SJ5 can bypass the L1–L4 filters |
| SCART | the second MCU footprint (IC8_V6, another pin mapping for a V6 Cabovisão firmware, not kept) drives `SCART_ACT_INV` |
| 4053 | R45 10K pulls SOM_DIR (B, C) up to VCC instead of down: the processed audio (SOM_OUT) goes out when the MCU does not drive it |

The MCU (IC3) pins, the video and audio connections, the 4051 wiring (including the X3 resistor DAC from PB5 /
PB7), the mux codes, the clamps (V_INV1 to WHITE, the other video lines to BLACK) and the audio path (normal /
inverted audio on the 4053, frequency inversion) are the same as on the V5: see the
[V5 pin table](../v5/README.md#mcu-pins-ic3), [connections](../v5/README.md#connections),
[4051 inputs](../v5/README.md#4051-inputs), [audio path](../v5/README.md#audio-path) and [`board.json`](board.json).

## Files

| File | Content |
|---|---|
| [`Multiplat AV processor2006.sch`](Multiplat%20AV%20processor2006.sch) | schematic, EAGLE 4 |
| [`schematic-v6.png`](schematic-v6.png) | picture of the schematic |
| [`board.json`](board.json) | board definition for the hardware emulator ([schema](../board.schema.json)) |
