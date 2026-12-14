---
name: avl-board-firmware
description: "Use when adding, importing, documenting or validating a hardware board or a firmware project for the Analog Video Lab: hardware/<id>/board.json + README, firmware/<folder>/firmware.json + README, the schemas, folder rules, build tools (avra build.py, EEPROM images), reading schematics and HEX-only firmware, reconstructing sources, deciding whether the web needs a new MCU profile / board driver / video driver / audio driver / keymap driver, emulator timing facts firmware relies on, and headless validation (parity, timelines, TV lock, decoded PNG frames). Boards today: V41, V5, V6, CV11 (AT90S1200 + 4051), Phasor (ATmega88 DACs), AVR NTSC (ATmega16 + 74LS195 ring counter, NTSC), AVR TV Game (ATmega168, two resistors, joypad), AVGA RGBI (ATmega168, resistor DAC, sync-recovering RGB monitor); firmware: V41 encoder+decoder, overlay, CV11 encoder+decoder, Phasor, AVR NTSC palette, AVR TV Game (Tetris, Snake; Tetris with music: avr-gcc build.py, sound engine in the video interrupt), AVGA tutorial, Pacman and SuperMario."
---

# Boards and firmware projects (Analog Video Lab)

The web lab (`web/`, skill `analog-video-lab`) is **agnostic**: it has no code for any particular board or
firmware. It discovers every `hardware/*/board.json` and `firmware/*/firmware.json` at build time and runs any of
them, as long as the configuration only uses what the lab supports (an MCU profile, a board driver, a video
driver and an audio driver that are registered). A new board or firmware is therefore, first, **data and
documentation**; code is added only when it needs something the lab does not model yet, and then it is added as a
generic profile or driver, never as a special case.

## Authority and provenance

- `firmware/v41-encoder+decoder/decoder.asm` is the historical V41 firmware source (original Portuguese comments).
- `firmware/v41-encoder+decoder/encoder-v2.asm` is generated from `encoder.tpl` (`tools/gen_encoder.py`): edit the
  template. `encoder-v1.asm/.hex` is a frozen reference, not in firmware.json.
- `firmware/cv11-encoder+decoder/CV11f.hex` is the original CV11 image (CRLF, never rewritten); `CV11f.asm` is a
  reconstruction that avra assembles back to it byte for byte (`tools/build.py` checks).
- `firmware/phasor/firmware/`, `src/`, `schematics/` are Linus Åkesson's release: read-only, never rebuilt or edited.
- `firmware/avr-tv-game/src/` is Ben Ryves's release (never edited); `src-tetris-music/` is this repository's copy
  with sound, built with avr-gcc by its `tools/build.py` (checks flash, stack margin and the committed HEX;
  `--write` replaces it). Its songs are text files (`music/*.txt` → `tools/music.py` → `music_data.h`): public-domain
  melodies or original tunes only, never data or arrangements taken from a copyrighted game.
- Third-party or original images are kept as released; derived files (EEPROM HEX from a raw dump, generated
  sources) are written next to them by the folder's `tools/build.py`.
- Repository documents and the Python emulators are reference data, not hardware validation; the lab's AVR
  emulation is the source of truth for firmware behaviour, and everything is emulator-only until measured.

## Supported configuration (what a manifest may use without web changes)

| Field | Supported values (registries in `web/src`) |
|---|---|
| firmware.json `mcu` | `AT90S1200`, `ATmega88`, `ATmega16`, `ATmega168` (`emulator/mcu.ts` profiles) |
| firmware.json `input` | `source`, `none` (board makes its own video), `tv1`..`tv5`, another program id |
| firmware.json `output` | `tv1`..`tv5`, unique; 1–5 programs |
| board.json `boardDriver` | `mux-4051` (select lines pick one of the `mux` inputs), `dac-avr-ntsc` (PORTA-direction luma ladder + 74LS195 ring-counter colour phases gated by DDRA, OC1A sync; generator; `levelWave`), `dac-phasor` (PORTD nibble DACs alternated by Timer1 OC1A / OC1B; generator), `dac-avga` (RGBI resistor DAC and two sync outputs) (`drivers/board/boardDrivers.ts`) |
| board.json `videoDriver` | `pal`, `ntsc` (NTSC-M: avr-ntsc), `avga` (RGB monitor with sync / resolution detection; PAL-timed images also give a luma-only composite view: `compositeView`, Raw view, scope, chaining) (`drivers/video/videoDrivers.ts`); `vga` named but not implemented (loading fails with a clear error) |
| board.json `audioDriver` | `none`, `spectralInversion-cv11`, `spectralInversion-v6`, `r2rDac-phasor` (generator; Phasor, AVR TV Game, AVGA: a Timer2 OC2B pin on PD3 = `audioDac5` works too) (`drivers/audio/audioDrivers.ts`) |
| board.json `keymapDriver` | `none` (default), `buttons-to-gnd` (push-to-make to GND, pins `button<Name>` dir in, pull-up = PORTx bit) (`drivers/keymap/keymapDrivers.ts`) |
| firmware.json `keymap` / `keys` | port of a board button → joystick control (`up down left right a b start select`); `keys`: control → `KeyboardEvent.code` (default arrows, KeyZ, KeyX, Enter, ShiftRight) |
| board.json pin `ohms` | series resistor into the video output, required on the pins `resistor-sum` handles (`syncOut`, `videoOut`) |
| board.json mux `signal` | `video`, `black`, `invertedBurst`, `invertedVideo`, `sync`, `levelDac` (+ `dac` bits / volts) (`drivers/board/mux4051.ts`) |
| board.json pin `signal` | any camelCase name, but each must be handled: emulator (`crystalIn`, `crystalOut`, `vcxoPull`), the board driver's `signals` (mux-4051: selects, `syncComparatorPlus/Minus`, `syncLine`, `whiteLevel`, observed `clamp`, `dataWindow`, `scartSwitch`, `vcxoLocked`) or the audio driver's controls |

The Firmware Loader panel shows, per board pin and mux input, who handles it (emulator / board / audio) and
flags unhandled signals; unknown MCU / drivers / inputs are errors that block loading.

### When the web must be extended (generic code only)

- **New MCU model** → a profile in `emulator/mcu.ts`: flash words, SRAM, EEPROM size (+ `eearh`), `ioEnd`,
  ports (PIN / DDR / PORT data addresses, bit count), comparator pins, I/O addresses (ACSR, EECR / EEDR / EEAR,
  WDTCR, SREG), Timer0 (counter, clock-select register / mask, TIFR / TIMSK, overflow vector + mask, optional CTC
  register / mask / value / OCR / compare vector), optional Timer1 (registers, OC1A / OC1B pins), optional Timer2 (`timer2`: only the OC2B pin as a sound source: CTC, toggle on OCR2B), watchdog base,
  interrupt extra cycles, EEPROM read stall. Peripherals the profile cannot describe yet are added to
  `avrBoard.ts` generically (keyed by the profile), not per firmware.
- **New output stage** (how MCU pins become video) → a board driver in `drivers/board/` implementing
  `BoardDriver` (`create(wiring, mcu)` → `active`, `watchedPorts` (bit masks per port), `watchesTimers`, `writeDelayCycles`,
  `output(state)`, `channel()`; `signals`; `generator` if it makes the whole composite; optional `comparator` /
  `digitalInput` for board inputs, against the video driver's `levels`). It may only output board output codes
  (`OUTPUT` in `drivers/board/boardOutput.ts`, incl. `levelDac` / `levelPair` / `levelWave`); a driver that depends on pin directions sets `watchedDdrs`, one that follows a slow timer pin `edgePins`.
- **New sound circuit** → an audio driver (`controls` = board signals as bits, `createProcessor()` integrating its
  RC network exactly between control changes; `generator` if it ignores the input).
- **New button wiring** (buttons to VCC, a matrix, a shift-register pad) → a keymap driver in `drivers/keymap/`
  (`signal(name)` for its button signals, `pinLevel(pressed, pullUp)`); the firmware maps its ports to the standard
  joystick controls, never to keys directly (the keyboard and the planned touch joystick both press controls).
- **New standard** → a composite one (as NTSC: `drivers/video/ntsc/ntscStandard.ts` + `ntscDriver.ts`) is a
  `CompositeStandard` data file + `createCompositeDriver`; another kind (e.g. VGA, placeholder `vga/vgaDriver.ts`)
  implements `VideoStandardDriver` (VGA also needs a multi-channel board output).
- Register it, add it to the schema descriptions, the tables above and in `web/README.md`, and keep the 4051
  boards bit-exact (parity check below).

## Hardware folders (`hardware/`)

- `README.md` (index: one row per board), `board.schema.json`, one folder per board; the folder name is the board id.
- Every board folder: `README.md` (parts, MCU pin table with the board.json signal names, connections, mux inputs
  with codes and signals or the output stage, clamps, audio path, files; everything in board.json must also be in it;
  say what was read from pictures / schematics or inferred, not measured) and `board.json`:
  `id`, `name`, `description`, `boardDriver`, `videoDriver`, `audioDriver` (the drivers model the board's
  circuits, so they belong to the board: a firmware run on another board gets that board's drivers; boards of different standards may be chained: each runs
  on its own, a warning says so), `video` {input, output}, `audio` {input, output} (boards that switch or make
  audio), `pins` [{pin, port (`P[A-G][0-7]` or `XTAL1/2`), signal (camelCase), dir in|out|clock, description}] for
  every wired MCU pin, `mux` (mux boards) {part, select [signals, A first], inputs [{channel `X0`..`X7`, code (port
  value that selects it through the select wiring), signal, description, dac? {bits [pin signals, LSB first],
  volts [2^bits]}}]}. Boards are standalone (no inheritance) and carry no MCU model or clock.
- Boards today (details in each README): `v41` (AT90S1200 + 4051, VCXO; TV Cabo), `v5` / `v6` (V41-compatible,
  select lines wired in reverse with the same codes, audio switching, LM393 inputs, X3 resistor DAC; Cabovisão and
  TV Cabo), `cv11` (AT90S1200 + 4051 on PD2-PD4, fixed crystal, MCU-switched audio; Cabovisão), `phasor` (ATmega88
  at 4 × fsc, two PORTD nibble DACs + diode-gated followers, PORTC sound DAC; no video input), `avr-ntsc` (ATmega16 at
  4 × NTSC fsc, PORTA-direction luma ladder, 74LS195 ring-counter phases gated by PA4-PA7 (wired as built, from the
  author's photos: the schematic draws them reversed), OC1A sync; no video input, no sound; NTSC), `avr-tv-game`
  (ATmega168 at 20 MHz, PD7 picture 450R + PB0 sync 900R into 75R: `resistor-sum`; six buttons PC0-PC5 to GND:
  `buttons-to-gnd`; 5-bit R-2R sound DAC on PB1-PB5 = `audioDac1`-`audioDac5` of `r2rDac-phasor` (added for Tetris
  with music; full schematic `hardware/avr-tv-game/schematic.svg`); no video input; monochrome PAL), `avga`
  (ATmega168 4-bit RGBI resistor DAC PD4-PD7 = B, G, R, I; `sync` = OC1B on PB2, `vsync` on PB1 for VGA modes; RGB monitor recovers timing; cxem.net/mc/mc87.php; PB1 and buttons are taken from config_hw.h / sources, beyond the
  supplied schematic). AVGA firmware includes the AVGA 0.22 VGA tutorial (25 MHz), PAL Pacman and SuperMario (Timer2 OC2B sound on PD3 = `audioDac5` of `r2rDac-phasor`);
  `pacman2.hex` (inferred ATmega16 pinout, incompatible) is in the folder but not registered. The PAL AVGA images are built for
  19.6608 MHz (Timer1 `ICR1` = 1258: a 64 µs line); learn a HEX image's clock from its measured line period, not
  from a source's `F_CPU`. The AVGA monitor draws the newest field the snapshot holds whole, each line from its own
  line-sync pulse (interlaced field markers sit half a line off the grid; the extra half-line pulse of the second field is not a picture
  line). Its PAL / NTSC view (the standard whose line time PB2 has) retimes the 64.04 µs lines to the standard's (frame length too: NTSC's is cut from the newest signal) about the seam (`avgaRetimed`, applied to the AVGA stage
  and every stage after it): scaling about the frame start put the buffer's hole inside the vertical sync.
- Equivalent wiring: a firmware's mux select pins are accepted on another board when every mux signal of its own
  board has the same port value there (V41 firmware on V5 / V6).
- Signal names are per circuit, not per meaning: similar names on different boards may be different controls
  (`audioInvert` / `audioDirect` on V5 / V6 vs `audioInverted` / `audioNormal` on the CV11); name them after the
  schematic's net or function, camelCase, and document each in the board README.

## Firmware folders (`firmware/`)

- `README.md` (index: folder, board, one line), `firmware.schema.json`, one folder per firmware, named
  `<board>-<name>` for board-specific firmware (`v41-encoder+decoder`, `cv11-encoder+decoder`; `overlay` predates
  the rule; imported projects keep their author's name: `phasor`).
- Every firmware folder: `README.md` (the only document for that firmware: how it works, build, tools, sim, tests,
  status, and a `## Manifest` section with everything in firmware.json: per program board, MCU / clock,
  input -> output, files, mapped ports; the drivers are documented in the board's README), `firmware.json`:
  `name`, `description`, `firmware` (1-5 programs) [{id (not source / none / tv1..tv5), name (also its TV screen and scope trace title), board (default board
  id), input, output, mcu (== the source's `.device`), clockHz,
  pins {port: board signal} (only the ports the program uses), asm (optional: omitted for HEX-only firmware or
  sources built with another toolchain), hex, eeprom (Intel HEX or null = erased)}]. Paths are relative to the
  folder and may be in subfolders (`firmware/flash.hex`); the lab bundles every `*.hex` / `*.eep` under the folder.
- Sources, `tools/`, `sim/`, `tests/` live inside the folder; tools are described only in its README; outside the
  folder a firmware is only a navigation entry (`firmware/README.md`, the root README's Firmware section). No
  per-folder `.gitignore` (build by-products are ignored by the root one).
- `tools/build.py` for avra sources: reads firmware.json, assembles each `asm` (avra via `AVRA` env), writes the
  flash HEX and a full EEPROM image, LF line ends, by-products in a temp folder; original images are compared, never
  rewritten. Imported releases: the tool only checks the images and converts raw dumps (`eeprom.raw` → Intel HEX).
- Firmware sources are UTF-8 with their line ends (the Python sim reads legacy Windows-1252 as a fallback).

## Adding a board or firmware (checklist)

1. Read the hardware (schematic, photos, datasheet): pins, output stage, audio path, clock, fuses.
2. Check the **supported configuration** table; extend the web generically only for what is missing.
3. `hardware/<id>/board.json` + README; `firmware/<folder>/firmware.json` + README (+ `tools/build.py` if images
   are built or converted).
4. Validate the manifests (schemas, references), run it headless (timing, output, lock, pictures), then in the
   browser (Firmware Loader panel: no ✗, every signal handled; screens, scope, audio).
5. Update the indexes and docs: `hardware/README.md`, `firmware/README.md`, root `README.md` (navigation and the
   Files table), the About credits (`web/src/panels/AboutPanel.tsx`), `web/README.md` and the `analog-video-lab`
   skill when a profile / driver was added, this skill's tables.

## Reading boards and HEX-only firmware

- EAGLE 4 `.sch` / `.brd` are binary: read the schematic pictures; zoom by cropping with ffmpeg (no PIL), e.g.
  `ffmpeg -i in.png -vf "crop=w:h:x:y,scale=2*w:2*h:flags=neighbor" /tmp/out.png`, then view the crop. ASCII
  schematics: trace junctions (`+`) vs crossings (`|`) carefully (e.g. which diode / OC pin gates which follower).
- No avr-objdump (only avra): disassemble with a small ad-hoc Python decoder kept in `/tmp`, never committed.
- A commented source reconstructed from a disassembly is committed only when avra rebuilds the original image from
  it; `tools/build.py` then checks it word for word.
- Note in the README what was read from pictures / schematics / a disassembly rather than run or measured.
- Reference captures (videos, screenshots) of real boards are the only colour / timing references; compare
  emulated pictures with them (e.g. hue histograms) and say so in the README.

## Emulator facts firmware relies on

- avr8js cycle counts match the datasheets for the instructions used (RCALL 3, RET / RETI 4, LPM 3, MUL 2);
  interrupt response 4 cycles (2 added to avr8js); one more instruction runs after `SEI` / `RETI`.
- Timer0 counts at CK only (prescaler 1); a `TCNT0` write wins over the count of the writing instruction (the
  TIMER write cycle does not count: an early-interrupt variant of the V41 encoder needed `TFIX = shift − 3`). CTC
  raises compare-A as the counter clears. Timer1 (ATmega88, ATmega16) fast PWM 14 / 15 waveforms come from its
  registers; a `TCNT1` write takes effect at the end of the 2-cycle store; OCR1A / OCR1B are double buffered (taken at
  BOTTOM), ICR1 is not. ATmega16: Timer1 compare / overflow interrupts at their cycle; SLEEP idle wakes 4 cycles
  after the interrupt (the avr-ntsc ISR is always entered from sleep: no latency jitter).
- Timer1 CTC (mode 4) and normal mode count with compare-A / overflow interrupts (ATmega168); TCNT1 reads give the
  count at the read cycle, so ISR jitter correction (AVR TV Game: leave CTC, read TCNT1L, 2-4 cycles on its low
  bits, CTC again) works. A CTC TOP written below the count is not modelled.
- A jitter-corrected video interrupt only absorbs the 1-4 cycle latency of an interrupted instruction: any `CLI`
  window (or ISR running with I clear) that a sync interrupt can hit moves that sync edge (Tetris with music: its
  nested sequencer returns with interrupts enabled; a `CLI` there gave short equalizing pulses). Each edge costs about
  60 cycles of ISR (entry, correction, exit): pulses shorter than ~3 us must be timed inside one handler.
- The lab's TV measures sync pulses 0.1-0.25 us shorter than the pin edges (slicing the band-limited signal): tune
  widths against its notes (Tetris with music: 27.4 us broad, 2.5 us equalizing pulses read as in tolerance).
- Buttons: `PINx` of keymap ports reads the keymap driver (pressed / pull-up) at the read cycle; headless, press with
  `runtime.setControls(bits)` between steps (`RuntimeProgram.keymap` from firmware.json `keymap`, control index =
  `controlIndex(name)`).
- Colour hue checks: decode the board's picture and compare it with the author's photos column by column; a
  mirrored set of hues (complementary colours on the V axis, U-axis hues right) means the subcarrier phases are
  wired the other way round (avr-ntsc: the schematic's QA..QD order was reversed as built).
- A board output recorded on a port write is timed at the OUT's start (mux boards; the downstream board sees it one
  cycle later: mux settling) or `writeDelayCycles` after it (DAC boards: 1).
- AT90S1200: 3-level hardware stack, no SRAM, no `LPM` (no flash tables: select regions with chains of 16-bit
  `subi` / `sbci` checks; `brcs` reaches only ±63 words: `brcc PC + 2` + `rjmp` in a macro). The Python sim
  assembler has no `PC+1`: use labels.
- Each board has its own clock (crystal error, ±40 ppm VCXO pull if wired) and a start phase per program
  (123.45 / 7.77 from `firmware/v41-encoder+decoder/sim/harness.py`, then 61.3, 211.9, 33.1): downstream boards
  must really lock to their input.

## Headless validation (scripts in `/tmp`, not committed)

- Run with Node's type stripping: a bench dir with a `node_modules` symlink to `web/node_modules`,
  `{"type":"module"}` and a resolve hook adding `.ts` to relative imports
  (`node --import ./hooks.mjs bench.ts`); import the lab modules by absolute path. Simplest: run from `web/` with
  `node --import ./tests/hooks.mjs /tmp/bench.ts`.
- `createLabRuntime(programs, palDriver)` with `boardWiring(board, audioDriver.controls)`, step 400 000 cycles per
  frame, `snapshot()` → per board `timeline` (frame positions, codes, levels, `pair`, `clock`, `seam`), `audio`,
  `status` (`clock.origin` = the clock grid at the snapshot's end; the app's board workers snapshot behind their own
  time: reproduce app-only effects with `createBoard` + `snapshot(labAt)`). Learn a firmware's timing from its timeline (writes per line, relative to 0H at 1.5 µs from the line
  start) instead of counting cycles.
- Pictures: `palDriver.drawFrame` on a stub 2D context (`createImageData` / `putImageData`) returns `{vertical}`;
  write the pixels as PPM and convert with ffmpeg to PNG, then view them (contact sheets with `xstack`).
- Signals: `palDriver.composite.signalAt(chain, line, u, pixels)` for decoded-vs-source checks and pulse widths below the
  sync slice; lock loss with `rt.loadFirmware(id, hex)` (e.g. a tiny pass-through program) and back; several
  `startPhase` values; for generator boards also line / field sync spacing in the timeline and vertical lock over
  snapshots taken at many seam positions.
- **Parity:** after any emulator / board-driver change, `npm test` (web/) must stay OK: every repository chain
  (incl. avr-ntsc on NTSC and avr-tv-game with a Down press) is hashed; only reviewed, intended changes go to
  `npm run test:update`. The 4051 boards (V41 enc → dec, CV11 enc → dec, V41 on V6)
  must stay bit-exact over 30 frames (timelines, audio controls, CPU status, write counts) against a baseline saved
  before the change.
- Firmware with Python tests keeps them green (`python3 firmware/v41-encoder+decoder/tests/run_tests.py quick`).
- A browser page keeps the board / firmware data it loaded: rebuild or restart the dev server, reload the page and
  load the firmware again after manifest changes.

## Manifest and documentation checks

- Both schemas with jsonschema in a venv (system pip is externally managed:
  `python3 -m venv /tmp/jsv && /tmp/jsv/bin/pip install jsonschema`).
- Board ids == folder names; unique pins / signals / ports per board; every mux `code` == the channel bits through
  the select ports; every firmware `pins` entry matches its board; inputs / outputs valid; `mcu` == `.device`;
  referenced files exist; `tools/build.py` reproduces the images byte for byte.
- Every relative Markdown link and anchor resolves (decode `%20`; GitHub slugs keep `_`).
- Imported projects may ship their own `.gitignore` (avr-ntsc's ignored `*.hex`; that line was removed): check that
  every `hex` / `eeprom` a firmware.json names is tracked (`git ls-files --error-unmatch <path>`) and drop the rule
  that hides it — CI (`npm test`) and the Pages build read them from the checkout.
- Moving or renaming: `git mv`, then update every path (READMEs, skills, `.gitignore`, tool docstrings, comments).
  The Documentation panel, Docker build and Pages trigger use wildcards (`hardware/*`, `firmware/*`): new folders
  need no change there.
