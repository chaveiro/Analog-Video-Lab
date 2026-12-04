# Firmware – CV11 encoder + decoder

The firmware of the [CV11 board](../../hardware/cv11/README.md): the board's original decoder, kept as its flash
image [`CV11f.hex`](CV11f.hex) with a source reconstructed from it ([`CV11f.asm`](CV11f.asm), commented), and a
new compatible encoder ([`cv11-encoder.asm`](cv11-encoder.asm)) that produces the coded signal the decoder
expects. Manifest: [`firmware.json`](firmware.json) (board `cv11`, two AT90S1200 at 10 MHz). The original
decoder's author was probably **Gremlins**, also the author of the [V41 decoder](../v41-encoder+decoder/README.md)
(not confirmed).

> Status: checked in the lab emulator only, not on hardware. The decoder's source and everything below about how
> it works were read from its disassembly, then confirmed by running the image in the emulator; the encoder was
> written from that analysis. Times in µs come from the emulator (relative to 0H, the leading edge of a sync
> pulse, with the board locked).

| File | What it is |
|---|---|
| [`CV11f.hex`](CV11f.hex) | The original decoder's flash image, Intel HEX (357 of 512 words), kept as it is |
| [`CV11f.asm`](CV11f.asm) | Its source, reconstructed from a disassembly with names and comments: avra assembles it to exactly `CV11f.hex` |
| [`cv11-encoder.asm`](cv11-encoder.asm) | The encoder (new, written for the lab) |
| [`cv11-encoder.hex`](cv11-encoder.hex) | Its flash image, built from `cv11-encoder.asm` (233 words) |
| [`firmware.json`](firmware.json) | Manifest: programs, board, MCU, clock, drivers, ports mapped to the CV11 board's signals |
| [`tools/build.py`](tools/build.py) | Build: assembles both sources with avra, writes `cv11-encoder.hex` and checks `CV11f.asm` against `CV11f.hex` |

## Manifest

| Program | Board | MCU, clock | Input → output | Flash / EEPROM |
|---|---|---|---|---|
| `encoder` (Encoder) | [`cv11`](../../hardware/cv11/README.md) | AT90S1200, 10 MHz | `source` → `tv1` (screen *Encoded*) | `cv11-encoder.hex` from `cv11-encoder.asm` / none (erased) |
| `decoder` (Decoder) | [`cv11`](../../hardware/cv11/README.md) | AT90S1200, 10 MHz | `encoder` → `tv2` (screen *Decoded*) | `CV11f.hex` (original; source `CV11f.asm`) / none (erased) |

Ports mapped to the board's signals (both programs): PB0 `syncComparatorPlus`, PB1 `syncComparatorMinus`, PB2
`audioInverted`, PB3 `audioNormal`, PB4 `audioVolume`, PB6 `scartSwitch`, PD2 `muxA`, PD3 `muxB`, PD4 `muxC`, PD6
`clamp`. Both programs write whole ports, so every wired CV11 signal on them is mapped. Neither uses the EEPROM.

## The coded signal

What the decoder expects and the encoder produces from a standard PAL input (half lines *h* count from 0 at the
start of line 1: *h* = 2 × (line − 1), + 1 for the second half):

| Part | Lines (*h*) | Coded signal | Decoder output |
|---|---|---|---|
| Picture | 24–310 (46–619), 337–622 (672–1243) | active video **inverted** (black ↔ white) from +9.9 µs to −0.5 µs before the next line; sync, burst and back porch as received | inverted again from +10.1 µs to −0.8 µs, black in the gaps (+9.7 to +10.1 µs, −0.8 to −0.2 µs), the rest as received; line 310 black after its line sync |
| Second broad group | 17, 18 and the first half of 19 (32–36); 330, 331 and the first half of 332 (658–662) | 5 extra broad pulses (sync from 0H to −4.4 µs before the next half line) | marks the signal as coded; blanked |
| Blanked lines around the group | 14–23 (26–45), 327–336 (652–671) | inverted from −0.5 µs: **no sync**, white level | black with its own line sync |
| Equalizing pulses | 623.5–625.5, 3.5–5.5, 311–313, 316–318 | **removed** (black) | regenerated (3.1 µs) |
| Broad pulses (field sync) | 1–3, 313.5–315.5 | as received | regenerated (27.8 µs) |
| VBI | 6–13.5, 318.5–326.5 | as received | passed through |
| Audio | | spectrum inverted | spectrum inverted again (restored) |

The decoder blanks lines 23, 310 and 336, which the lab counts as picture lines. On the other picture lines the
output matches the source. The encoder's edges (−0.5 / +9.9 µs) sit in the middle of the decoder's black gaps.
Both boards lock to the same sync edge to within one cycle (0.1 µs); from several power-up phases the edges kept
at least 0.14 µs from the gap ends. A TV without the decoder gets an inverted picture with no equalizing pulses
and a second field sync 16 lines after the first: it loses vertical hold (the lab's TV view rolls).

### What the decoder uses, and what the encoder can scramble

Read from the decoder's code and checked by running it. In coded mode the decoder builds its output from three
sources only: its own sync and black, the input as received (VBI lines; picture lines from −0.2 to +9.7 µs;
line 310 and 623 from −0.2 to +5.2 µs), and the input inverted (picture lines). Everything else in the input
only matters where the decoder samples its comparator:

| What the decoder reads | Where | So the input must have |
|---|---|---|
| Sync edge, phase lock (uncoded: every line start; coded: line starts of VBI and picture lines, ignored without sync) | −0.1 to +0.4 µs | H sync on picture and VBI lines; elsewhere it can go (the uncoded lock coasts and relocks) |
| Broad pulse search, uncoded (5 half lines in a row low) | about +20 µs, every half line | the field sync's broad pulses; the second group 32 half lines later (field 1); nothing else low there 5 times in a row |
| Lock check, coded (5 of 5 low, once per field) | about +20 µs | broad pulses on the field sync half lines and on the second group |
| Clamp (PD6 on when high) | +6.9 µs | nothing (the lab's clamps are ideal) |

The encoder therefore scrambles every part the decoder rebuilds: it removes the equalizing pulses and replaces the
lines around the second group (sync included) with white, and inverts line 310. It cannot touch the picture
beyond inverting it (the decoder only re-inverts: no line shuffling or level changes), the sync and burst of
picture lines, the VBI lines (teletext passes through), or the broad pulses. The decoder also tolerates 7
fields in a row without either broad group before it drops out.

## Decoder (CV11f)

[`CV11f.asm`](CV11f.asm) holds the whole program with comments; in short:

- **Half-line interrupt.** Timer0 counts the CPU clock. Its overflow interrupt runs every half line (32 µs = 320
  cycles): inside the handler it waits for the next overflow (256 cycles), then adds `r21` to TCNT0 (`0xC3`
  nominal, 64 more cycles). The main loop idles in NOPs just before the overflow, so the interrupt always enters
  with the same latency. It also flips `r19` bit 0 before every interrupt: 0 means "before a line start", 1
  "before mid-line".
- **Writes.** Each interrupt writes mux codes held in `r0`..`r9` at fixed times around the next 0H:
  `r1`/`r2` −4.4 µs, `r3` −0.8, `r4` −0.2, `r5` +2.8, and in line states 8–15 also `r6` +5.2, `r7` +6.0,
  `r8` +9.7, `r9` +10.1 µs. A clamp pulse (PD6, +6.9 to +9.3 µs) fires when the comparator is high. Codes:
  `0x00` video, `0x04` inverted video, `0x10` black, `0x14` sync.
- **Phase lock.** Six comparator samples, one per cycle around 0H (`r10`..`r15`), give `r21 = 0xC0 +` the
  number of low samples among the first five. The lock settles with the sync edge between the 2nd and 3rd
  sample. No sync at a line start moves the half-line parity. In coded mode the phase is only measured on VBI
  and picture lines, and only when `r15` shows a sync.
- **Uncoded mode** (after reset). Every code is `0x00` (pass through), VOL (PB4) and SOMI (PB2) are on, SCART
  (PB6) is off.
  - `r16`, the comparator sampled at about +20 µs, is low only inside broad pulses. `r20` counts half lines in a
    row with `r16` low.
  - When `r20` reaches 5, the field sync has been found and the half-line counter `r24:r23` (1–625) restarts
    at 5.
  - If instead `r23` is already `0x25` (37: a second group of broad pulses 32 half lines after the field sync),
    the decoder enters coded mode. `0x26` (the other field's group, 33 half lines after) is ignored.
- **Coded mode** (`r19` bit 4). VOL off, and the field is rebuilt by a line sequencer: `r26` is the state and
  `r25` the half lines left in it. The cycle runs from state 9 back to state 9 (*a* / *b* below = the two
  fields, picked by `r19` bit 1, which flips every field):

  | State | Half lines | Output |
  |---|---|---|
  | 9 | 20 | black, line sync −0.2 to +5.2 µs (lines 14–23 / 327–336; the second broad group is checked here) |
  | `0x0A` | 1 | first picture half line: inverted from +10.1 µs |
  | `0x0B`, `0x0C`, `0x0D` | 256, 256, 59 | picture: video −0.2 to +9.7 µs, black, inverted +10.1 µs to −0.8 µs, black |
  | `0x0E` → `0x0F` | 2 (*a*) / 1 (*b*) | black (end of field) |
  | 0 | 5 | pre-equalizing pulses (sync −0.2 to +2.8 µs) |
  | 1 | 5 | broad pulses (sync −0.2 µs to the next half line's −4.4 µs); flips `r19` bit 1; SCART |
  | 2 → 7 | 5 | post-equalizing pulses |
  | 8 | 17 (*a*) / 16 (*b*) | VBI lines passed through |

  One field is 626 half lines from state 9 to state 9 and the other 624. The field sync it rebuilds still
  follows every 625 half lines, which keeps the interlace.
- **Lock check**, once per field, in state `0x0A`:
  - `r17` counts low `r16` samples over the 5 half lines of the field sync (state 1 and the first of state 7).
  - `r18` counts them over 5 half lines of state 9, where the second group is.
  - A count of 5 clears its nibble of `r28`; anything else adds one (low nibble field sync, high nibble second
    group).
  - After 8 fields in a row without either, the decoder returns to uncoded mode (pass through).
- **SCART.** In coded mode PB6 toggles every field for the first 21 fields, then stays on.

### Audio: spectral inversion

This is what the CV11 board's audio driver `spectralInversion-cv11` ([`board.json`](../../hardware/cv11/board.json)) models.

| | |
|---|---|
| State | `r29` holds the `PORTB` value; the reset routine writes `0x14` (VOL, PB4, and SOMI, PB2, on) |
| Coded mode | `r19` bit 4 (above); entering it clears VOL (PB4) and SOMI (PB2); only coded mode writes the switches |
| Switching | every interrupt (every 32 µs) picks SOMI (PB2, inverted audio) before a line start and SOMN (PB3, normal audio) before mid-line (`r19` bit 0) |
| Pulse | the chosen switch is closed by a `PORTB` write, then both are opened again at a fixed Timer0 count (`0xCD`–`0xD1`, fine-timed), so each half line takes one short sample |

The audio is sampled at 31.25 kHz with its sign flipped on every sample: that multiplies it by ±1 at the line
rate, which mirrors its spectrum around the line frequency, 15.625 kHz (frequency inversion: a tone at *f*
comes out at about 15.625 kHz − *f*). The same switching scrambles and descrambles, since inverting twice
restores the original.

The audio circuit, from the [CV11 schematic](../../hardware/cv11/schematic.png) (see the
[board notes](../../hardware/cv11/README.md#audio-path)): SOMN closes IC1A (the audio), SOMI closes IC1B (the
audio inverted by IC4B); both charge the hold capacitor C23 (5.6 nF) through R39 (3.3K), τ = 18.5 µs, and hold
it while open. IC4A amplifies it: gain 5.7 with VOL off, about 1.3 with VOL on (IC1C puts R38 180R across R33).
So in uncoded mode (SOMI and VOL on) the audio passes inverted at the low gain, and coded mode (VOL off) makes up
for the short samples with about 13 dB more gain. The V5 and V6 boards have the same normal /
inverted audio switch on a 4053 ([V5 audio path](../../hardware/v5/README.md#audio-path)); with their Cabovisão
firmware (not available) they handled the audio the same way, toggling SOM_INV (PB5) every half line.

## Encoder

[`cv11-encoder.asm`](cv11-encoder.asm) uses the decoder's timing scheme: the same half-line interrupt, NOP-idle
main loop, sync-edge sampling and `r21` phase lock.

- **Field sync.** It finds the field sync of its input: 5 half lines in a row with the comparator low at about
  +20 µs. The 5th falls in the first half of line 3 (field 1) or the second half of line 315 (field 2), which
  sets its half-line counter *h* (0–1249) to 5 or 630, again on every field. Until the first one is found it
  passes its input through.
- **Regions.** For the next half line it walks *h* down the frame's regions (a chain of 16-bit subtractions, as
  the AT90S1200 has no `LPM` for tables): as received, equalizing, blanked, second group, picture.
- **Codes.** Each interrupt writes four codes, prepared by the one before:

  | Code | Time | What it does |
  |---|---|---|
  | A | −4.4 µs | ends a broad pulse, or keeps the inversion on picture lines |
  | B | −0.5 µs | video before the sync edge (black on equalizing half lines, inverted on blanked ones) |
  | C | +0.5 µs | sync on the second-group half lines |
  | D | +9.9 µs | inverted video on picture lines |

  On blanked half lines A stays video: at −4.4 µs after a VBI line it would race the decoder's own switch.

  A clamp pulse (PD6, +6.9 to +9.3 µs) fires on line starts outside broad pulses, with the same timing either
  way.
- **Audio.** It closes SOMI before every line start and SOMN before every mid-line, in step with the decoder.
  The two ±1 sequences therefore cancel. VOL stays on (the low IC4A gain, about 1.3): the decoder's gain of 5.7
  in coded mode then brings the audio back to about its original level. SCART stays off.

## Build

```
python3 firmware/cv11-encoder+decoder/tools/build.py
```

[avra](https://github.com/Ro5bert/avra) must be on the PATH (`apt install avra`), or set `AVRA=/path/to/avra`.
The script assembles `cv11-encoder.asm` into `cv11-encoder.hex` (LF line ends). It also assembles `CV11f.asm`
and checks it word for word against the original `CV11f.hex`, which it never rewrites. Assembler by-products
stay in a temporary folder.

## Tests

Run headless in the lab emulator (`createLabRuntime`, encoder → decoder on two CV11 boards, a horizontal
grey-ramp source), from several power-up phases:

- The decoder enters coded mode within the second frame, with no lock misses (`r28 = 0`).
- The decoded picture lines 24–308 and 337–621 match the source sample for sample. The only differences are
  the decoder's own blanking and regenerated sync, as in the table above.
- The lab's TV receiver model holds vertical sync on the source and the decoded signal, and loses it on the
  encoded signal (no equalizing pulses). The receiver's equalizing pulse tolerance was widened to 3.4 µs for the
  CV11's 3.1 µs pulses.
- Both boards close SOMI at line starts and SOMN at mid-line, in step.
- Lock loss: with the encoder replaced by a pass-through program, the decoder counts the missing second group in
  the high nibble of `r28` (`10` … `70`) and returns to pass through on the 8th field (VOL and SOMI on, PORTB
  `14`). With the encoder back, or after a decoder reset, it is in coded mode again within 3 fields.

Fed a plain PAL signal, the decoder stays in uncoded mode and passes it through.

Audio, headless through the lab's audio path (`audio-driver/audioWorklet.ts` with the controls both boards
recorded): a 1 kHz tone (0.5) leaves the encoder only as its mirror image at 14.6 kHz (the 1 kHz tone is gone)
and the decoder as 1 kHz again at 0.38 (−2.4 dB), flat within 1 dB from 300 Hz to 10 kHz; the mirror image
stays 26 dB below it at 1 kHz (13 dB at 10 kHz, where the encoder's samples settle least).

In the browser lab: load *CV11 Encoder + Decoder* in the Firmware Loader panel and start the emulators. The *Encoded*
screen shows the inverted picture and rolls (no equalizing pulses); *Decoded* shows the source. On the scope, zoom
to lines 1–15 (or 309–320) to see the equalizing pulses on the Source TV trace missing from the Encoded one, and
the white, sync-free lines from line 14. With a video source, the **Audio / Muted** button of each panel switches
its sound (one panel at a time: unmuting one mutes the others): *Encoded* plays the scrambled audio (spectrum
inverted), *Decoded* the restored audio. After rebuilding
the HEX, rebuild the lab and reload the page.
