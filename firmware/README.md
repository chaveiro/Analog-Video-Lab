# Firmware – encoder and decoder

Two programs for the **same board** (see [the hardware notes](../hardware/README.md)): an Atmel
**AT90S1200** at **10 MHz** driving a **4051** analog multiplexer. The decoder is the original descrambler
firmware, the encoder is a new program that produces the coded signal the decoder expects. The coded
signal itself is described in [the protocol notes](../docs/PROTOCOL.md).

> Both programs were checked only in emulation (the Python emulator in `sim/` and the browser lab in
> `web/`), not on real hardware.

| File | What it is |
|---|---|
| [`decoder.asm`](decoder.asm) | Original decoder (Portuguese comments by its author) plus the optional `[KEY]` extension |
| [`encoder.asm`](encoder.asm) | Encoder, **generated** – do not edit by hand |
| [`encoder.tpl`](encoder.tpl) | Encoder source; the unrolled data-bit code is inserted at `@@DATA@@` |
| [`key.inc`](key.inc) | EEPROM image with the shared key; ships as `FF FF FF FF` = standard mode |

## The chip and its limits

| Resource | AT90S1200 | Decoder uses | Encoder uses |
|---|---|---|---|
| Flash | 512 words | 463 words | **512 words** (full) |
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

## Encoder (`encoder.asm`)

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
   * lines 335, 336, 622, 623 get the **reference pulse**: sync level from +14 µs to +59 µs;
   * every other line is regenerated as sync + black only – no equalising or broad pulses are sent.
4. **Send the data line** (lines 5 and 317, `dline`). 24 bits, ~0.78 µs each, as unrolled code:
   every bit is a few instructions followed by exact padding so it lands on the decoder's sample
   instants. Bytes sent: `K` (nonce), `V` and `B` (pattern `0xFF` = normal or `0x00` = inverted, XOR
   the key mask).
5. **Rotate the flags.** A counter (`seqn`) steps the four (video, burst) combinations field by field,
   the nonce `K` advances by `0x3B` per data line, and `kmix` prepares the key mask for the next data
   line while there is time.

### Why `encoder.tpl` and `gen_encoder.py`

Counting the padding between the 24 bits by hand is error-prone, and the bit train may need moving
on real hardware. [`tools/gen_encoder.py`](../tools/gen_encoder.py) writes that block (bit `k` at cycle
`131 + 8·(k mod 4) + 31·(k div 4)` after the line edge, shifted by `PAD0`) and inserts it into
`encoder.tpl`:

```
python3 tools/gen_encoder.py        # PAD0 = 11 (default)
python3 tools/gen_encoder.py 12     # move the bits 0.1 µs later
```

The files keep their original Windows-1252 encoding (Portuguese comments); the generator reads and
writes them as Latin-1, byte for byte.

## Shared key (optional)

Both programs compute the same 8-bit function `F` with the 4-byte key in EEPROM 0..3:

```
for i = 3..0:  t = key[i] + 1 ;  X = swap(X + t) ^ t
```

An erased EEPROM gives `t = 0` at every step, so `F` is four nibble swaps = identity: **standard mode**,
compatible with the original coded signal. With a key, the decoder mis-reads the flags unless the
encoder holds the same key. It is a pairing code, not encryption – see the protocol notes, §5 and §6.

## Build and test

```
python3 tools/gen_encoder.py                                   # only after editing encoder.tpl
avrasm2 -fI -I firmware firmware/decoder.asm -o decoder.hex -e decoder.eep
avrasm2 -fI -I firmware firmware/encoder.asm -o encoder.hex -e encoder.eep
python3 tests/run_tests.py quick                               # emulator tests, no hardware
```

Keys, programming with `avrdude` and the bring-up steps are in [USAGE.md](../USAGE.md). The browser
lab runs the same two programs (`web/public/firmware/*.hex`) on emulated cores.
