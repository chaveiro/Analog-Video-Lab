# Hardware – V6 (Multiplat AV processor, revision of the V5)

The V6 revision of the [V5](../v5/README.md), also for **Cabovisão** and **TV Cabo** (video scrambling, and audio scrambling on Cabovisão); original design by **Casainho**, like the V5: the same MCU wiring (V41 port functions, so V41 firmware runs
unchanged, plus audio switching and the LM393 sync line / white level comparators). Board definition for the
emulator: [`board.json`](board.json) (video driver `pal`, audio driver `spectralInversion-v6`).

> Read from the schematic picture, not measured on a real board. Only the schematic is here (no layout or
> parts list).

![V6 schematic](schematic-v6.png)

## Changes from the V5

| | |
|---|---|
| Filters | solder jumpers SJ2–SJ5 can bypass the L1–L4 filters |
| SCART | the second MCU footprint (IC8_V6, another pin mapping for a V6 Cabovisão firmware, which existed but is lost) drives `SCART_ACT_INV` |
| 4053 | R45 10K pulls SOM_DIR (B, C) up to VCC instead of down: the processed audio (SOM_OUT) goes out when the MCU does not drive it |

The MCU (IC3) pins, the video and audio connections, the 4051 wiring (including the X3 resistor DAC from PB5 /
PB7), the mux codes, the clamps (V_INV1 to WHITE, the other video lines to BLACK) and the audio path (normal /
inverted audio on the 4053, frequency inversion) are the same as on the V5: see the
[V5 pin table](../v5/README.md#mcu-pins-ic3), [connections](../v5/README.md#connections),
[4051 inputs](../v5/README.md#4051-inputs), [audio path](../v5/README.md#audio-path) and [`board.json`](board.json).

## Audio path

Read from [`schematic-v6.png`](schematic-v6.png) (IC6 LM358, IC7 4053, bottom left).

| Stage | Parts | What it does |
|---|---|---|
| Input | AIL+MONO (X1 pin 6) through C21 47 µF = SOM_CODIF | the processed path takes the left / mono channel only |
| Inverter | IC6A, R41 / R40 47K (gain −1), bias R3600 100K / R42 2.7K / C24 1 µF | the inverted copy |
| Switch | 4053 X: X0 = SOM_CODIF, X1 = IC6A output, A = SOM_INV (PB5) | one copy is always connected (no hold) |
| Filter | R39 3.3K, C23 5.6 nF to ground; R37 / R3500 10K, C20 10 nF from the + input to ground, C22 10 nF from the R37 / R3500 node to the − input | low-pass |
| Amplifier | IC6B, R33 24K / R34 1K | gain 25 at low frequencies |
| Output | R30 / C18 → SOM_OUT_L, R31 / C19 → SOM_OUT_R (the same signal) | mono |
| Output select | 4053 Y / Z: Y0 = AIL, Z0 = AIR (direct, stereo), Y1 / Z1 = SOM_OUT; B, C = SOM_DIR (PD0), R45 10K pull-up | to AOL / AOR (X1 pins 3 / 1) |

R3200 and R43 (1.2K) load the op-amp outputs to ground. C22 goes to IC6B's − input rather than to its output:
from the drawn values the response from the 4053 to SOM_OUT is 25 (28 dB) at 100 Hz, 16.5 at 1 kHz, 5.5 at
3 kHz, 1.65 at 10 kHz and 1.16 at 15.6 kHz (it tends to −R33 / R37 = −2.4 at high frequencies). A gain of 25
would clip line-level audio, so the board was probably fed a lower level or built with other values; the lab's
`spectralInversion-v6` driver (modelled on this V6 path, also used by the V5) models only the R39 / C23 low-pass at
unity gain: SOM_INV picks the left input or its inverted copy, SOM_DIR the direct (stereo) or processed (mono)
audio. Pull resistors (R45) are not modelled.

## Files

| File | Content |
|---|---|
| [`Multiplat AV processor2006.sch`](Multiplat%20AV%20processor2006.sch) | schematic, EAGLE 4 |
| [`schematic-v6.png`](schematic-v6.png) | picture of the schematic |
| [`board.json`](board.json) | board definition for the hardware emulator ([schema](../board.schema.json)) |
