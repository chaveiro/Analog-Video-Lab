# Phasor board

Linus Åkesson's (lft) demo board for [Phasor](https://www.linusakesson.net/scene/phasor/index.php) (2010): an
ATmega88 that generates a colour PAL composite signal and four-channel music on its own. It has no video input
and no multiplexer: the MCU drives the video and sound DACs directly. The firmware that runs on it is in
[`firmware/phasor/`](../../firmware/phasor/README.md).

![The Phasor board ("Phasor by lft, 100302"): the ATmega88, the 17.73447 MHz crystal, the R-2R resistor ladders, the two BC547C followers and 1N4148 diodes, the Sound and Video RCA jacks, the ISP header and the +9 V input](pcb.jpg)

The board description below was read from the author's ASCII schematic
([`firmware/phasor/schematics/schematic.txt`](../../firmware/phasor/schematics/schematic.txt), from his release
`lft-phasor-src.tgz`; the breadboard layout is in `firmware/phasor/schematics/cad.pdf`) and from the photo of
the board above (from the project page). Nothing was measured: the voltages are a model.

## Schematic

Redrawn from the author's ASCII schematic with IEC (European) symbols; the net names are the `board.json`
signals. The +5 V regulator and the +9 V input seen on the photo are not in the original schematic.

![Phasor schematic: ATmega88, two R-2R video DACs into diode-gated BC547C followers, the R-2R sound DAC, the crystal](schematic.png)

## Parts

| Part | Use |
|---|---|
| ATmega88 (DIP-28) | the whole demo: video, music, timing |
| 17.73447 MHz crystal, 2 × 22 pF | CPU clock = 4 × the PAL colour subcarrier (4.43361875 MHz) |
| 2 × BC547C | emitter followers, emitters tied together: the video output |
| 2 × 1N4148 | from each follower's base to a Timer1 output pin (OC1A / OC1B) |
| 2K / 1K resistors | two 4-bit R-2R ladders (video), one 6-bit R-2R ladder (sound) |
| 2K, 442R | each video ladder's output node: 2K to VCC, 442R to GND, then 442R into the base |
| 10 µF | sound output coupling |
| 5 V regulator, LED | power from +9 V (board photo) |
| ISP header | RESET, SCK, MISO, MOSI to the programmer |

The fuses select the external crystal with no clock divider (low fuse `E7`, see
`firmware/phasor/firmware/fuse_bits_readme.txt`).

## MCU pins

| Pin | Port | Signal (`board.json`) | Connection |
|---|---|---|---|
| 2 | PD0 | `videoDacA0` | DAC A bit 0 (LSB): 2K into the R-2R ladder (2K to GND at its end) |
| 3 | PD1 | `videoDacA1` | DAC A bit 1 |
| 4 | PD2 | `videoDacA2` | DAC A bit 2 |
| 5 | PD3 | `videoDacA3` | DAC A bit 3 (MSB), at the ladder output node (2K to VCC, 442R to GND) → 442R → base of the upper BC547C |
| 6 | PD4 | `videoDacB0` | DAC B bit 0 (LSB): second ladder (2K to GND at its end) |
| 11 | PD5 | `videoDacB1` | DAC B bit 1 |
| 12 | PD6 | `videoDacB2` | DAC B bit 2 |
| 13 | PD7 | `videoDacB3` | DAC B bit 3 (MSB), node → 442R → base of the lower BC547C |
| 15 | PB1 (OC1A) | `videoEnableB` | 1N4148 from the lower base: low pulls DAC B's base down, so DAC A drives the output |
| 16 | PB2 (OC1B) | `videoEnableA` | 1N4148 from the upper base: low pulls DAC A's base down, so DAC B drives the output |
| 23–28 | PC0–PC5 | `audioDac0`–`audioDac5` | sound DAC, 6-bit R-2R (PC0 LSB, 2K to GND at its end; PC5 MSB at the output) → 10 µF → sound RCA |
| 9, 10 | XTAL1, XTAL2 | `crystalIn`, `crystalOut` | 17.73447 MHz crystal |

PB0 is not connected; PB3–PB5 (MOSI, MISO, SCK) and PC6 (RESET) only go to the programmer. AREF is not
connected.

## Video output

Each 4-bit ladder (Thévenin 1K, VCC · n / 16) drives a node with 2K to VCC and 442R to GND, so the node sits at
(VCC · n / 16 / 1K + VCC / 2K) / (1/1K + 1/2K + 1/442R): 0.66 V for n = 0 up to 1.91 V for n = 15. The node goes
through 442R to a BC547C base; both emitters are tied to the video output, so the output is the higher of the two
bases minus Vbe (out = max(VA, VB) − 0.7 V, as the author puts it). A diode from each base to a timer pin pulls
that base down to a diode drop while the pin is low, so the other DAC wins.

Timer1 runs in fast PWM mode 14 (TOP = ICR1 = 3, one count per CPU clock) with OCR1A = OCR1B = 1, OC1B
non-inverting and OC1A inverting: OC1B is high and OC1A low for counts 0–1, the other way round for counts 2–3.
The output is DAC A (PORTD low nibble) for two cycles and DAC B (high nibble) for the next two: a square wave at
17.73447 MHz / 4 = the colour subcarrier, between two levels the firmware sets with one `out PORTD`. The firmware
makes the sync (PORTD = `0x00`, both DACs at 0), black (`0x33`) and the colour burst (`0x22` / `0x33` / `0x44`
written every cycle) the same way.

Model levels (Vbe 0.65 V, diode 0.6 V, no base current; the output never goes below 0 V):

| DAC code | Node | Output |
|---|---|---|
| 0 (sync) | 0.66 V | 0.01 V |
| 3 (black) | 0.91 V | 0.26 V |
| 15 | 1.91 V | 1.26 V |

One code is 83 mV: sync to black is 0.25 V (PAL: 0.3 V) and black to code 11 is 0.66 V (PAL white: 0.7 V above
black). A TV adjusts this with its sync AGC; the lab's receiver does the same.

## Sound

PC0–PC5 drive a 6-bit R-2R ladder (2K / 1K, PC5 the MSB); its output goes through 10 µF to the sound RCA. The
firmware writes one sample per video line (15.625 kHz).

## In the lab

`board.json` names the drivers that model these circuits:

- `boardDriver`: `dac-phasor` (`web/src/drivers/board/dacPhasor.ts`): the two DACs, the diode-gated followers and
  the Timer1 waveforms → a board output of two levels alternated every half subcarrier period (a *level pair*).
  The board generates its whole composite: it takes no video input. The diodes switch straight from the timer pins
  while the levels go through the ladders and the base networks, so the gate edges are modelled 3/8 of a CPU cycle
  (21 ns) ahead of the DAC steps: read from captures of a real board (the greetings scene's magenta-pink heart and
  orange text, the blob scene's blue-violet), not measured. Edge for edge (no lead) the swapped-level colours cancel
  in the TV's delay line (a grey heart, olive text); half a cycle turns them too red.
- `videoDriver`: `pal`: a TV screen fed by a board that generates its own composite is decoded by a TV receiver
  (sync separation, burst-locked colour demodulation, PAL delay line), not from the source picture: the digital
  model receiver (the screen's **Model**, default) or the exact sampled one (**PAL**).
- `audioDriver`: `r2rDac-phasor` (`web/src/drivers/audio/r2rDac-phasor.ts`): the sound DAC and its coupling
  capacitor (into an assumed 10K line input); the board makes its own sound, so no source is needed.

## Files

| File | Content |
|---|---|
| [`board.json`](board.json) | board definition for the lab ([schema](../board.schema.json)) |
| [`pcb.jpg`](pcb.jpg) | photo of the author's board (project page), above |
| [`schematic.png`](schematic.png), [`schematic.svg`](schematic.svg) | the schematic redrawn with IEC symbols, above |
| [`tools/schematic.py`](tools/schematic.py) | draws `schematic.svg` with [schemdraw](https://schemdraw.readthedocs.io) (`pip install schemdraw` in a venv, then `python3 hardware/phasor/tools/schematic.py`; PNG on white: `ffmpeg -i hardware/phasor/schematic.svg -f lavfi -i color=white -filter_complex "[0]scale=2400:-1[s];[1][s]scale2ref[bg][s];[bg][s]overlay=shortest=1,format=rgb24" -frames:v 1 hardware/phasor/schematic.png`) |
| [`firmware/phasor/schematics/schematic.txt`](../../firmware/phasor/schematics/schematic.txt) | the author's ASCII schematic |
| `firmware/phasor/schematics/cad.pdf`, `cad.eps` | the author's breadboard layout |
