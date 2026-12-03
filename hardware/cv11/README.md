# Hardware – CV11 (2005)

A board for **Cabovisão**, a Portuguese cable TV operator of the time that scrambled the audio as well as the
video. Original author probably **Gremlins**, like the [V41 decoder](../../firmware/v41-encoder+decoder/README.md)
(not confirmed). A different design from the V41 family, with its own pin mapping: a fixed 10 MHz crystal (no VCXO), the
clamp switches on PD6, the 4051 selected from PD2–PD4 and audio switched by the MCU. V41 firmware does not run on
it; its own firmware is in [`firmware/cv11-encoder+decoder/`](../../firmware/cv11-encoder+decoder/README.md).
Board definition for the emulator: [`board.json`](board.json) (video driver `pal`, audio driver
`spectralInversion-cv11`).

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
| 14 | PB2 | SOMI: closes IC1B, charging the hold capacitor C23 with the audio inverted by IC4B | `audioInverted` |
| 15 | PB3 | SOMN: closes IC1A, charging C23 with the audio | `audioNormal` |
| 16 | PB4 | VOL: closes IC1C (R38 across R33), IC4A gain about 1.3 instead of 5.7 | `audioVolume` |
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
| Audio | SCART audio in, through the 4053 (IC5) Z section; one channel (mono) | IC4A through R30 / C18 and R31 / C19 to both SCART audio outputs (mono) |

The firmware scrambles / descrambles the audio by spectral inversion: SOMI (inverted) and SOMN (normal) are
closed alternately every half line, see the [CV11 firmware audio notes](../../firmware/cv11-encoder+decoder/README.md#audio-spectral-inversion).

## Audio path

Read from [`schematic.png`](schematic.png) (bottom left). The path is mono: one input, the same output on both
SCART audio outputs.

| Stage | Parts | What it does |
|---|---|---|
| Input | IC5 4053, Z section | the SCART audio in |
| Inverter | IC4B LM358, R41 / R40 47K (gain −1), bias R36 100K / R42 47K / C24 1 µF | the inverted copy |
| Switches | IC1A 4066 (control SOMN, PB3): the audio; IC1B (control SOMI, PB2): the inverted copy | pick the copy |
| Hold | R39 3.3K, C23 5.6 nF | a closed switch charges C23 (τ = 18.5 µs); open switches hold it |
| Amplifier | IC4A LM358 through R37 22K; R33 4.7K / R34 1K + C17 10 µF | gain 1 + R33 / R34 = 5.7 |
| Volume | IC1C 4066 (control VOL, PB4), R38 180R | puts R38 across R33: gain about 1.3 |
| Output | R30 100R / C18 22 µF, R31 100R / C19 22 µF | to the SCART audio outputs |

R32 and R43 (1.2K) load the op-amp outputs to ground. As drawn, C21 (22 nF) goes from IC4A's + input to ground:
with R37 that would be a 330 Hz low-pass, far below the audio band, so it is probably wired or valued differently
on the board; the lab does not model it.

So the CV11 samples the audio: each switch pulse charges C23 part of the way towards the normal or inverted copy,
and C23 holds the value until the next pulse. The decoder firmware leaves SOMI and VOL on when the signal is not
coded (the audio passes inverted, at the low gain) and turns VOL off in coded mode, where the short pulses
charge C23 less: the 5.7 gain makes up for it. The board's audio driver `spectralInversion-cv11` models this circuit.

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
