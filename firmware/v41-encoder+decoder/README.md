# Firmware – encoder and decoder

Two programs for the **same board** (see [the hardware notes](../../hardware/v41/README.md)): an Atmel
**AT90S1200** at **10 MHz** driving a **4051** analog multiplexer. The decoder is the original descrambler
firmware, the encoder is a new program that produces the coded signal the decoder expects. The coded
signal itself is described in [the protocol notes](PROTOCOL.md).



## About the V41 decoder project

The **V41** was a small video processor built around an Atmel AT90S1200
microcontroller, a 4051 analog multiplexer, 4066 analog switches and a 10 MHz crystal pulled to lock onto the incoming line synchronisation.

It circulated in Portugal under several names, including,
**Processador de Vídeo Multifunções**, **Dejav** and **"Box TVRabo"** 
from around 1997 until around 2007. 

This repository preserves its firmware and schematic and adds a compatible encoder.

![Photo](../../hardware/v41/pcb.jpg)

Boxes like this were used in Portugal to descramble analog pay-TV channels without authorisation, until the cable
operators moved to digital. The decoder presented here is a real source code that was shared on the internet at the time, the original author name is Luis and used the nick name **Gremlins** in forums at the time (2002-2006). He also designed the
[V41 board](../../hardware/v41/README.md).

The box watched the line sync and re-inverted the parts of the picture that the operator had inverted, namely the video and the colour burst. One data line per field (lines 5 and 317) told it which parts to flip.
Other variations also scrambled audio.

This repository is a technical and historical preservation of that design.

It contains:

- the decoder firmware, with its original (Portuguese) comments;
- a new encoder, so the same hardware can also produce a coded signal;
- an optional shared-key mode, so that only paired encoder and decoder boards
  decode each other;
- the schematic, protocol notes, and an emulator with tests;
- the **Analog Video Lab**, a browser laboratory that runs both firmwares in real time on PAL video.

It is aimed at retro-video enthusiasts, people studying analog TV and embedded
firmware, and anyone who wants a private, self-contained scrambler / descrambler
pair for their own signals. 


### Known Enforcement, 2004–2007

| Date | Event |
|---|---|
| Feb 2004 | TV Cabo files more than 50 complaints with the police about  piracy equipments (*Público* headline). |
| 25 Mar 2004 | During the Inter Milan–Benfica match on SportTV, TV Cabo changes the code and synchronisation on illegal digital units. *Correio da Manhã* reports measures aimed at "caixas caseiras ilegais" (illegal home-made boxes) and any unit TV Cabo did not sell. A TV Cabo source calls it the first yellow card against piracy. However, the internet community was not discouraged, by the next morning, someone had already found a way around the change (a v42 closed souce, not the provided here), which was then sold at high prices on electronics stores.|
| Sep 2005 | Three suspects are arrested in operations in Cascais, Leiria and Porto, with dozens of "boxes", computers and software CDs seized. Illegal access is said to sell for about €100 or less. The tip-offs came from FEVIP, the video publishers' anti-piracy association. |
| Oct 2006 | The Council of Ministers approves a decree, later Decreto-Lei 176/2007, that also punishes private users of "ilegal devices", with fines of roughly €500 to €3,740. The government estimates 40,000 to 80,000 illegal connections, and Portugal Telecom reports more than 250 crime process under way. |
| May 2007 | TV Cabo announces a €15 million card swap for its digital customers (about 800,000). |
| Dec 2007 | The first convictions are reported: two men from a shop in Valongo receive 80 days of effective prison for altering equipment to unlock TV Cabo channels. |


## What it does

The decoder locks to the 15.625 kHz line sync, counts lines, and when it sees
the reference pulse pairs it enters *coded mode*. In coded mode the picture is
inverted (video and/or burst, window by window) and two **data lines** (5 and
317) tell it, field by field, which parts are inverted; it re-inverts them with
the 4051. The encoder does the reverse: from a clean PAL input it regenerates
sync/burst/video windows and inserts the reference pulses and data lines.



| File | What it is |
|---|---|
| [`decoder.asm`](decoder.asm) | Original decoder (Portuguese comments by its author) plus the optional `[KEY]` extension |
| [`encoder-v2.asm`](encoder-v2.asm) | Encoder (v2, with the advanced-sync blocks), **generated** – do not edit by hand |
| [`encoder.tpl`](encoder.tpl) | Encoder source; the unrolled data-bit code is inserted at `@@DATA@@` |
| [`encoder-v1.asm`](encoder-v1.asm), [`encoder-v1.hex`](encoder-v1.hex) | The first encoder (v1, sync always at the regular place), kept for reference; not in `firmware.json`, not rebuilt |
| [`key.inc`](key.inc) | EEPROM image with the shared key; ships as `FF FF FF FF` = standard mode |
| [`encoder-v2.hex`](encoder-v2.hex), [`decoder.hex`](decoder.hex) | Assembled flash images (`tools/build.py`), the files the browser lab loads (named in `firmware.json`) |
| [`encoder-eeprom.hex`](encoder-eeprom.hex), [`decoder-eeprom.hex`](decoder-eeprom.hex) | EEPROM images (`tools/build.py`, the key from `key.inc`) |
| [`firmware.json`](firmware.json) | Manifest: board, MCU, clock, drivers, ports for both programs – see [Manifest](#manifest) |
| [`tools/`](tools) | Build script, key tool, encoder generator, figure generator – see [Build](#build) and [Tools](#tools) |
| [`sim/`](sim) | Python AT90S1200 emulator + AVRASM-dialect assembler, PAL signal generator, the encoder → decoder closed loop and the original decoder (reference for the bit-exact test) |
| [`tests/`](tests) | Emulator test-suite – see [Tests](#tests-emulator-no-hardware) |

## What you need

* The V41 board (see [the hardware notes](../../hardware/v41/README.md)): AT90S1200 @ 10 MHz, 4051 mux, VCXO
  trimmer C1.
* An AVR assembler (AVRASM2 or avra) and an ISP programmer that writes **flash and EEPROM** of an
  AT90S1200 (`avrdude -p 1200`).
* Python 3 (+ numpy for the emulator tests, matplotlib for the figures).

## Roles: one board = one firmware

| Board | Flash | Input | Output |
|---|---|---|---|
| **Decoder** | `decoder.asm` | coded PAL on the SCART input | normal PAL |
| **Encoder** | `encoder-v2.asm` | clean PAL (625 lines) on the SCART input | coded PAL |

Both use the same hardware. The encoder drives the 4051 select lines PD3..PD5 exactly like the
decoder and relies on the same comparator input (sync) and VCXO circuit.

## Manifest

[`firmware.json`](firmware.json) runs both programs in the lab, the encoder feeding the decoder:

| Program | Board | MCU, clock | Input → output | Flash / EEPROM |
|---|---|---|---|---|
| `encoder` (Encoder) | [`v41`](../../hardware/v41/README.md) | AT90S1200, 10 MHz | `source` → `tv1` (screen *Encoded*) | `encoder-v2.asm` → `encoder-v2.hex` / `encoder-eeprom.hex` |
| `decoder` (Decoder) | [`v41`](../../hardware/v41/README.md) | AT90S1200, 10 MHz | `encoder` → `tv2` (screen *Decoded*) | `decoder.asm` → `decoder.hex` / `decoder-eeprom.hex` |

Ports mapped to the board's signals: both use PB0 `syncComparatorPlus`, PB1 `syncComparatorMinus`, PB3
`vcxoPull`, PB4 `clamp`, PB7 `vcxoLocked`, PD3 `muxA`, PD4 `muxB`, PD5 `muxC`; the decoder also PB2
`dataWindow` and PB6 `scartSwitch`. The V5 and V6 boards have the same port functions, so both run on them too.

### Audio

Neither program handles audio (audio driver `none`); the V41 board has no audio path. On the V5 / V6, which
scramble audio by spectral inversion ([V5 audio path](../../hardware/v5/README.md#audio-path)), both programs
set `DDRB = FC` and never set bit 5, so SOM_INV (PB5) stays low (normal, never inverted audio), and `DDRD = 38`
leaves SOM_DIR (PD0) an input, so the board's R45 decides: the original audio on the V5 (pull-down), the
filtered normal audio on the V6 (pull-up). A spectrally inverted (scrambled) soundtrack is not descrambled.

## The chip and its limits

| Resource | AT90S1200 | Decoder uses | Encoder uses |
|---|---|---|---|
| Flash | 512 words | 463 words | **506 words** (6 free) |
| Hardware stack | 3 levels | 2 levels | **3 levels** (full) |
| SRAM | none – only 32 registers | registers only | registers only |
| EEPROM | 64 bytes | key, 4 bytes | key, 4 bytes |
| Clock | 10 MHz crystal, pulled as a VCXO | 1 cycle = 0.1 µs | 1 cycle = 0.1 µs |

There is no RAM: every variable lives in a register (`linhal`/`linhah` line counter, `flag` bits,
the `zona*` mux codes, ...). One TV line is 64 µs = **640 cycles**, so every output edge is placed by
counting instructions.

## Shared skeleton

Both programs are built the same way.

1. **32 µs sections.** Timer0 counts the CPU clock and overflows every 320 cycles, i.e. twice per TV line:
   a *line start* section and a *mid-line* section (`aosce` bit of `flag`). All the work happens in the
   overflow interrupt `tmrov`.
2. **Deterministic interrupt entry.** The main loop (`int3`) waits until the timer reaches 249 and then
   runs only 1-cycle `nop`s, so the interrupt always fires with the same latency. It also resets the
   watchdog (16 ms) every half line: if the timing ever breaks, the chip restarts.
3. **Mux codes at fixed cycles.** The ISR writes prepared codes to `PORTD` (PD3..PD5 = 4051 A/B/C) at
   fixed instants: line sync, black, burst window, black, video window. The codes are kept in the
   registers `zonaA`..`zonaH` and are changed between lines, never inside the timed part.
4. **Line-sync PLL.** Right after the line edge the ISR samples the comparator (sync slicer on
   AIN0/AIN1) five or six times (`osci`, `osc1`, `osc2`, `osc3`, `oscf`, `oscv`). The first sample that
   is not at sync level tells how early or late the incoming sync is:

   | Sync seen | Action |
   |---|---|
   | very early | software step: next section shorter (`ace = 196`) |
   | early | pull the crystal up (PB3 `osc0`) |
   | on time | hold; PB7 `evco` = locked indicator |
   | late | pull the crystal down |
   | very late | software step: next section longer (`ace = 194`) |

   `ace` is added to the timer at the end of the ISR, so it sets the length of the next section
   (195 = nominal). With the trimmer C1 near its centre the crystal follows the input line rate.
5. **Clamp.** PB4 pulses during the back porch (unless `ace` disables it) to clamp the input video.

### Mux codes

| Code | Name | 4051 input | Output |
|---|---|---|---|
| `0x00` | `vn` / `bn` | X0 | video (or burst) as received |
| `0x08` | `pr` | X1 | black level |
| `0x10` | `bi` | X2 | inverted burst |
| `0x20` | `vi` | X4 | inverted video |
| `0x28` | `sy` | X5 | sync level |

### Port pins

| Pin | Name | Use |
|---|---|---|
| PB0, PB1 | AIN0, AIN1 | comparator: sync slicer (`ACSR` bit 5 = 0 means sync level) |
| PB2 | `cdata` | decoder: high while it samples the data bits (handy trigger for a scope) |
| PB3 | `osc0` | VCXO pull (frequency up / down) |
| PB4 | `clamp` | input clamp pulse |
| PB6 | `sw` | decoder: SCART switching, set after coded frames are seen |
| PB7 | `evco` | VCXO locked indicator |
| PD3..PD5 | A, B, C | 4051 select |

## Decoder (`decoder.asm`)

The decoder turns the coded signal back into normal PAL. It starts in **pass-through**: every mux code
is `vn`, so the input goes straight to the output.

1. **Find the reference pulses.** In the mid-line section it checks the comparator at +22.0 µs and
   +30.7 µs. A coded signal has a sync-level pulse there on two consecutive lines (pairs 335+336 and
   622+623). The line counter must agree: a pair that ends on line **623** switches to **coded mode**
   (`codif`) and restarts the zone machine; a pair anywhere else resets the counter.
2. **Zone machine.** In coded mode the register `zona` steps through the parts of a field, and `czona`
   counts the sections or lines left in each zone. The first zones run every 32 µs and regenerate the
   equalising and broad (field sync) pulses that the coded signal does not carry; the field parity
   (`quadro`) toggles once per field. The later zones run once per line and select the black lines,
   the data line and the picture lines.
3. **Read the data line** (lines 5 and 317, `ldata`). PB2 goes high and three registers (`desco`,
   `video`, `burst`) are filled by a shift loop with a sentinel bit, 8 comparator samples each. Bit 1 is
   black, bit 0 is sync level.
4. **Decide.** `video ^= desco`, `burst ^= desco` and the ones are counted: **5 or more = normal,
   4 or less = inverted**. The two flags choose the codes for the picture lines: `zonaH` (video
   window: `vn` or `vi`) and `zonaF` (burst window: `bn` or `bi`).
5. **Lose the signal.** `falha` counts fields without reference pulses; after a few the decoder calls
   `cnorm` and goes back to pass-through (also on a channel change). PB6 follows coded mode for the
   SCART switching.

The **only** change to the original program is the `[KEY]` part: one `rcall keymix` before the XOR and
the `keymix` routine itself. With an erased EEPROM (`FF FF FF FF`) `keymix` is the identity, and the
test-suite checks that the output is bit-exact with the original firmware.

## Encoder (`encoder-v2.asm`)

The encoder takes a clean PAL signal (625 lines) and produces the coded one.

1. **Lock to the input.** The PLL ladder is the same as in the decoder's normal-channel branch, so the
   output lines follow the input line sync.
2. **Find the field.** In the mid-line section it looks at the comparator 22 µs after the line start.
   A sync level there means a broad pulse: 3 such line starts = field 1 (lines 1–3), 2 = field 2
   (lines 314–315). The line counter is corrected from that, and a confidence counter (`conf`) must
   reach 3 consistent fields before any coding starts.
3. **Prepare the next line** (`nextline`, in the mid-line section):
   * picture lines 24–308 and 337–621 get the video window (`vn` or `vi`) and burst window
     (`bn` or `bi`) from the current flags;
   * picture lines with line bit 4 set (blocks of 16: 24–31, 48–63, 80–95, …) get the **advanced
     sync** (`zonaB2` = `sy`, `zonaS` = `pr`, see below);
   * lines 335, 336, 622, 623 get the **reference pulse**: sync level from +14 µs to +59 µs;
   * every other line is regenerated as sync + black only – no equalising or broad pulses are sent.

   Before a data line it also builds the three data bytes, including the key mask. The `kmix` … `kmixe`
   block reads the key from EEPROM.
4. **Send the data line** (lines 5 and 317, `dline`). 24 bits, ~0.78 µs each, as unrolled code:
   every bit is a few instructions followed by exact padding so it lands on the decoder's sample
   instants. Bytes sent: `K` (nonce), `V` and `B` (pattern `0xFF` = normal or `0x00` = inverted, XOR
   the key mask).
5. **Rotate the flags.** A counter (`seqn`) steps the four (video, burst) combinations field by field,
   and the nonce `K` advances by `0x3B` per data line.

### Advanced sync (v2)

A raw capture of the original TV Cabo signal shows the line sync in two positions, switching in blocks of
lines, so a TV shows the picture torn into horizontally shifted bands. In v2 the line-start section
writes `zonaB2` at +2.2 µs, the regular sync at +4.6 µs (`zonaC`) and `zonaS` at `leu1`, +6.9 µs. On a
normal line these are black, sync and sync. On a shifted line they are sync, sync and black, so the
4.7 µs sync starts **2.4 µs early**. The line-start timing also differs from v1 (next section).

The decoder decides the 2.4 µs. It samples the sync in a first window (`osci` … `oscf`), and 24 cycles
later in a second one (`ler2`) when the first sees none. Its software step `subi ace,24` is the same
24 cycles. An edge in either window reads as "on time", so the decoder stays locked through the blocks
and regenerates its own sync at the regular place: the decoded picture is the same as with v1. Other
placements fail in the emulator ([protocol notes](PROTOCOL.md), §3.1). The block pattern (line bit 4,
`SHIFTBIT`) is this encoder's choice; the capture only shows that blocks exist.

### Line-start timing (v2)

The decoder cannot change, so the encoder places its windows where the decoder's land on a clean signal. v1
locked its regenerated sync 1.15 µs ahead of the input 0H: its burst window opened before the input sync had ended
(the sync's tail passed: a 0 V dip, a 1.3 V spike on inverted-burst lines) and its video window 0.85 µs before the
input picture (a white pulse on inverted lines), and the decoder, locked 1.15 µs ahead of that, put a
black / white / black band at the left of the decoded picture, a burst too short for the standard and wide broad
pulses. v2:

- samples the input sync in one window (13 cycles after the line-start black, `zonaB2`; no second `ler2` window: the
  input is a clean sync, never 2.4 µs late), so the regenerated sync starts about 0.6 µs after the input 0H;
- opens the burst window (`zonaF`) 4.1 µs after its sync starts (interrupt + 8.7 µs), before the decoder's (its
  sync + 4.3 µs): no sync is left in the decoder's window. The regular sync is therefore 4.1 µs wide, below the
  standard's 4.5 µs (the encoded screen's warning says so); the advanced sync stays 4.7 µs;
- opens the video window (`zonaH`) at interrupt + 14.1 µs, before the decoder's (its sync + 9.7 µs): the decoder
  inverts nothing the encoder did not.

With the PAL source in the lab, the decoded TV screen is then standard (no warning): the decoder's sync about
0.5 µs early, a full burst, no band at the left. The decoder is unchanged, and the tests still check that it gives
the original decoder's output.

To stay within 512 words with the key, v2 computes the key mask inline in `nextline` (v1 had a `kmix`
subroutine and a register `kpre`, now `zonaS`) and uses shorter delays (`rcall pausar` for the 7-cycle
pad before the sync window).

### Why `encoder.tpl` and `gen_encoder.py`

Counting the padding between the 24 bits by hand is error-prone, and the bit train may need moving
on real hardware. The generator (see [Tools](#tools)) writes that block (bit `k` at cycle
`131 + 8·(k mod 4) + 31·(k div 4)` after the line edge, shifted by `PAD0`) and inserts it into
`encoder.tpl`, writing `encoder-v2.asm`. The sources are UTF-8, the original Portuguese comments included (only comments contain
non-ASCII text, so the assembled HEX does not depend on the encoding).

## Shared key (optional)

Both programs compute the same 8-bit function `F` with the 4-byte key in EEPROM 0..3:

```
for i = 3..0:  t = key[i] + 1 ;  X = swap(X + t) ^ t
```

An erased EEPROM gives `t = 0` at every step, so `F` is four nibble swaps = identity: **standard mode**,
compatible with the original coded signal. With a key, the decoder mis-reads the flags unless the
encoder holds the same key. It is a pairing code, not encryption – see the [protocol notes](PROTOCOL.md), §5 and §6.

### Standard mode (no key) – default

1. Assemble `decoder.asm` / `encoder-v2.asm`, program the flash.
2. Leave the EEPROM **erased** (`FF`). A new/blank AT90S1200 already is.
3. Done: this encoder works with the *original, unmodified* decoder firmware, and the patched decoder
   works with any original-compatible coded signal.

`key.inc` ships as `FF FF FF FF`; assembling with it generates no non-default EEPROM.

### Keyed mode

The key is **4 bytes** (8 hex digits) in EEPROM addresses 0..3; encoder and decoder must hold the
**same** key. Create it with the key tool (see [Tools](#tools)), then write it to both boards – **no
re-assembling needed**, the flash is the same for every key:

```
avrdude -p 1200 -c <programmer> -P <port> -U eeprom:w:keys/mykey.eep.hex:i
```

The AT90S1200 has no bootloader: use ISP, and verify with `-U eeprom:r:-:i`. Back to standard mode:
write `keys/standard.eep.hex` or just erase the chip. To bake a key into the build instead, the key tool
copies it to `key.inc` and the assembler emits a `.eep` next to the `.hex`. **Do not commit a real
`key.inc`** – run `git update-index --skip-worktree firmware/v41-encoder+decoder/key.inc` first, or restore
the default before committing.

Rules:

* Same key on both boards, 4 bytes. Anything else behaves like a different key.
* `FF FF FF FF` is standard mode, not a key. Keys with some `FF` bytes are fine.
* Wrong key / mixed standard + keyed: the decoder still *locks* (sync is key-independent) but mis-reads
  the inversion flags, so the picture is wrongly (un)inverted, mostly scrambled and flickering. In
  emulation 11–52 % of the data lines still gave the right flags by chance (1-bit-different key: 11 %;
  missing key on one side: ~50 %); it is not a lock-out.
* Keep keys out of git (`keys/` is ignored). Treat the key as a pairing code, not a secret.

## Build

```
python3 firmware/v41-encoder+decoder/tools/build.py         # encoder-v2.asm from encoder.tpl, then avra: *.hex + *-eeprom.hex
avrdude -p 1200 -c <prog> -U flash:w:firmware/v41-encoder+decoder/decoder.hex:i      # decoder board
```

The build regenerates `encoder-v2.asm` from `encoder.tpl` (see [Tools](#tools)) and writes `encoder-v2.hex`,
`decoder.hex` and the EEPROM images `encoder-eeprom.hex`, `decoder-eeprom.hex` (the key from `key.inc`;
all `FF` = standard mode). With AVRASM2 instead:
`avrasm2 -fI -I firmware/v41-encoder+decoder firmware/v41-encoder+decoder/decoder.asm -o decoder.hex -e decoder.eep`.
Fuses: the AT90S1200 has
none for the clock – use the 10 MHz crystal XT1. The firmware enables the watchdog itself. Adjust trimmer
**C1** so the VCXO sits near its centre (the decoder only acquires if the sync edge falls inside its
capture window). Check the pins (see [Port pins](#port-pins)) against your copy of the schematic.

The browser lab runs the same two programs (the `encoder-v2.hex` / `decoder.hex` named in `firmware.json`) on emulated cores.
Its EEPROM editor writes key bytes 0..3 of either program, as `avrdude` would.

## Bring-up and calibration

Do this with a scope or logic analyser, encoder first:

1. Feed the encoder clean PAL; check regenerated sync (4.1 µs, starting about 0.6 µs after the input's) every
   64 µs on the output, 2.4 µs early (and
   4.7 µs wide) on the picture lines of the shifted blocks (24–31, 48–63, …).
2. Feed the encoder output to a **standard-mode** decoder board. Watch decoder PB2 (data marker): it must
   pulse on lines 5 and 317. If it never does, the reference pulses (lines 335/336, 622/623) are not seen:
   check the comparator threshold (`TH` in the emulator = sync threshold).
3. Bit alignment: the data bits are emitted aligned to the decoder's sampling instants so that the
   decoder's first register reads `111` + the top 5 bits of the nonce. If your analog path adds delay,
   shift `PAD0` (default 11, 1 cycle = 0.1 µs) with the generator and rebuild. In emulation the sample
   instants sit 0.30 µs (min) from the nearest bit edge at 11, but only 0.10–0.20 µs at 9 or 13, so a
   delay of 2 cycles matters; the flags are robust to errors in the non-key bits but not to a whole-bit
   shift in keyed mode.
4. Only then program keys.

## Tests (emulator, no hardware)

```
python3 firmware/v41-encoder+decoder/tests/run_tests.py quick     # ~1 min: size, key functions, std->std, keyed->keyed, std==original
python3 firmware/v41-encoder+decoder/tests/run_tests.py           # + mismatched-key scenarios (several minutes)
```

## Status

* Everything was validated **on the emulator** (AVR core + an analog model of the board), not on hardware.
* The sources use an AVRASM-style dialect (`.def .equ exp2() low() high() .eseg .db .include`); they were
  assembled and run with the bundled Python mini-assembler, **not yet with Atmel AVRASM2**.
* The encoder uses 506 of the 512 flash words and all 3 hardware stack levels;
  the decoder ISR has ~34 cycles of margin left in the data-line routine with the key mixer (`KEYLEN = 4`).
* Assumptions that need a scope: data-slicer threshold, analog inversion, burst phase, the exact bit
  alignment of the data lines (see [Bring-up and calibration](#bring-up-and-calibration)).

## Tools

Run them from the repository root.

### `tools/keytool.py` – shared keys

```
python3 firmware/v41-encoder+decoder/tools/keytool.py gen mykey                     # random key
python3 firmware/v41-encoder+decoder/tools/keytool.py passphrase "our secret" mykey  # derived from a passphrase (SHA-256)
python3 firmware/v41-encoder+decoder/tools/keytool.py set 1A2B3C4D mykey            # you choose the 8 hex digits
python3 firmware/v41-encoder+decoder/tools/keytool.py show keys/mykey.eep.hex       # inspect (also reads .key and .inc)
python3 firmware/v41-encoder+decoder/tools/keytool.py table 1A2B3C4D                # full F table, to compare with the firmware
python3 firmware/v41-encoder+decoder/tools/keytool.py standard                      # keys/standard.* = no key
python3 firmware/v41-encoder+decoder/tools/keytool.py install mykey                 # copy keys/mykey.inc to key.inc
```

Each key command writes, in `keys/` (git-ignored): `mykey.key` (hex text), `mykey.inc` (assembler EEPROM
image), `mykey.eep.hex` (Intel HEX), and prints the self-test vector `F(0..3)`. To change a key, run it
again with new digits or a new name. The tool holds the same `F` and `encoder_mask` functions as the
firmware; the test-suite checks both programs against them for every input.

### `tools/gen_encoder.py` – encoder generator

Writes the unrolled data-bit block into `encoder.tpl` and saves `encoder-v2.asm` (see
[Why `encoder.tpl`](#why-encodertpl-and-gen_encoderpy)):

```
python3 firmware/v41-encoder+decoder/tools/gen_encoder.py        # PAD0 = 11 (default)
python3 firmware/v41-encoder+decoder/tools/gen_encoder.py 12     # move the bits 0.1 µs later
```

### `tools/make_figures.py` – protocol figures

Runs encoder → decoder in the Python emulator and draws the figures of the protocol notes into
`img/` (needs numpy, matplotlib and Pillow; ~20 s):

```
python3 firmware/v41-encoder+decoder/tools/make_figures.py
```
