---
name: analog-video-lab
description: "Use when recreating or extending the Analog Video Lab (web/): a browser PAL signal laboratory that runs firmware.json programs (up to five AVR emulators, e.g. the AT90S1200 V41 or CV11 encoder/decoder, or the ATmega88 Phasor demo) on board.json boards in real time. Covers manifest discovery and validation, board wiring vs firmware pins, MCU profiles (timers, EEPROM, ports), one board worker per program, board drivers (mux-4051, dac-phasor: MCU outputs -> board video output), signal chains (source / none / tvN / program inputs, tvN outputs), PAL frame generation through a replaceable video driver, mux signals, the composite PAL receiver for boards that generate their own signal, board audio drivers (spectralInversion-cv11, spectralInversion-v6, r2rDac-phasor generator; board.json boardDriver / videoDriver / audioDriver), dynamic TV screens and scope traces, the Firmware panel (load, board override, flash, EEPROM), the Firmware Emulator panel (per-program CPU stats), sources (test cards, images, files, HLS, M3U playlists via sources.json), performance throttling and Docker deployment."
---

# Analog Video Lab + Encoder/Decoder

## Repository and documentation

- Repository: <https://github.com/chaveiro/Analog-Video-Lab>. Published image:
  `ghcr.io/chaveiro/analog-video-lab`.
- Layout: `firmware/v41-encoder+decoder/` (decoder.asm original, encoder.tpl -> generated encoder-v2.asm, encoder-v1.asm/.hex = old v1 reference, key.inc, README.md, PROTOCOL.md + `img/`
  (coded-signal protocol and its figures), `tools/` = build, keytool,
  encoder generator, figure generator, `sim/` + `tests/` = Python AT90S1200 emulator and closed-loop tests), `firmware/overlay/`,
  `firmware/cv11-encoder+decoder/` (original decoder HEX + reconstructed source, new encoder), `firmware/phasor/`
  (Linus Åkesson's Phasor demo: original `firmware/` images and `src/` avr-gcc sources and `schematics/`, all
  read-only as released; `tools/build.py` writes `phasor-eeprom.hex` from `firmware/eeprom.raw`), `hardware/` (one folder per board: `v41/` with the board photo, `v5/`,
  `v6/`, `cv11/`, `phasor/`), `docs/img/` (README screenshot), `web/` (the lab), `deployment/` (Docker). Folder rules: see
  [Hardware and firmware folders](#hardware-and-firmware-folders).
- Docs to keep in sync with changes: root `README.md` (project, lab features, Docker one-liner; for the firmware and
  hardware only navigation to `firmware/README.md` and `hardware/README.md`), `firmware/README.md` and
  `hardware/README.md` (indexes of their folders, navigation only),
  each firmware and board folder's `README.md` (the only document for it; firmware READMEs include their tools,
  sim and tests; all of them, with other Markdown files in those folders such as
  `firmware/v41-encoder+decoder/PROTOCOL.md`, are shown in the Documentation panel), `web/README.md` (developer documentation with Mermaid diagrams: signal
  chain, threads, per-frame sequence, worker protocol, emulation, signal model, sources, code map),
  `deployment/README.md` (Docker), this skill.
- Firmware folders: every firmware gets its own folder under `firmware/` with its sources, tools, built HEX files
  and README; outside it, a firmware appears only as a navigation entry (`firmware/README.md`, the root README's
  Firmware section). Tools are described only in their folder's README. No per-folder `.gitignore`: build
  by-products (`*.obj`, `*.eep.hex`, ...) are ignored by the root one.
- README screenshot: `docs/img/analog-video-lab.png` (both READMEs point to it).

## Authority and provenance

- Treat `firmware/v41-encoder+decoder/decoder.asm` as the historical firmware source.
- Treat `firmware/v41-encoder+decoder/encoder-v2.asm` and its Intel HEX as the generated encoder (edit `encoder.tpl`).
- Treat repository documents and Python emulators as emulation/reference data, not hardware validation.
- Real firmware execution emulated in AVR8js or equivalent software CPU core is the real source of truth for firmware behavior and the only input to it is by simulation of the source PAL raster and analog signals feeding the encoder and output from the 4051 mux to feed the decoder
- Never claim real PAL/analog hardware equivalence where only AVR8js and a software waveform model exist.
- Initial Pal generation is done in software, simulating the 625-line PAL raster and associated analog signals from a video or static image source used as a video still frame, before feeding it to the encoder.

## Single source-of-truth pipeline

The signal chain must be explicit and directional:

```text
Static image or decoded media frame
  -> 625-line PAL raster generator
  -> analog original/CVBS source signal
  -> encoder X1 pin 20 input
  -> encoder AT90S1200 + 4051 mux inputs
  -> encoded 4051 mux output / encoded CVBS
  -> encoded frame raster
  -> encoded frame scope trace
  -> decoder X1 pin 20 input
  -> decoder AT90S1200 + 4051 mux inputs
  -> decoded 4051 mux output / decoded CVBS
  -> decoded frame scope trace
  -> decoder frame raster
```

Never bypass this chain by hard-coding an encoded or decoded image.

## Code map (`web/src`)

| File | Role |
|---|---|
| `lab/manifests.ts` | Build-time discovery (`import.meta.glob`) of `firmware/*/firmware.json`, `hardware/*/board.json` and the firmware images (`firmware/*/**/*.hex`, lazy `?raw` chunks, loaded from the paths in firmware.json, subfolders allowed; nothing under `web/public`). Manifest types. Default firmware `v41-encoder+decoder`. |
| `lab/labConfig.ts` | `resolveLab(entry, boardOverrides)`: programs (≤ 5) with board, MCU profile, chain (upstream program ids, source first; `input` `source` or `none` = no upstream), wiring, checks (pins firmware vs board vs MCU, board signals vs emulator / board / video / audio driver, mux codes, ids / inputs / outputs / drivers). `runtimePrograms`, `chainTimelines`, `formatClock`. |
| `lab/wiring.ts` | `boardWiring(board, audioControls)`: board.json → plain-data wiring (board driver name, port pin → signal, input pins, mux select port bits, channel → mux signal id + DAC, VCXO pull, audio control bits). |
| `lab/signals.ts` | `SignalSupport` roles; `EMULATOR_SIGNALS` (crystalIn / crystalOut / vcxoPull). |
| `board-driver/boardDriver.ts`, `mux4051.ts`, `dacPhasor.ts`, `boardDrivers.ts` | Board driver contract (`create(wiring, mcu)` → `BoardOutput`: `active`, `watchedPorts`, `watchesTimers`, `writeDelayCycles`, `output(state)`: code / level / level2 / period / duty / origin in CPU cycles, `channel()`; `generator` = output never depends on the video input; `signals`), the 4051 boards (`mux-4051`: select lines → channel signal / `levelDac` volts / `open`), the Phasor (`dac-phasor`: PORTD nibble R-2R DACs into diode-gated BC547 followers, Timer1 OC1B / OC1A pick DAC A / B every 2 cycles → `levelPair`; out = max(bases) − 0.65 V, pulled base ≤ 0.6 V; node = (VCC·n/16/1K + VCC/2K)/(1/1K + 1/2K + 1/442)), registry by board.json `boardDriver`. |
| `lab/useLabRuntime.ts` | Hook: load a firmware (images from firmware.json, remembered in `analog-video-lab:firmware`), drive `labWorker.ts`, snapshots, run state, flash / EEPROM per program. |
| `video-driver/videoDriver.ts` | Driver contract (`VideoStandardDriver`: `cyclesPerSecond`, `signals`, `signalAt(chain)`, `inputVoltageAtCycle`, `comparator`, `digitalInput`, `drawFrame(chain, key)`) and helpers: `MUX` signal ids, mux chain, timelines (`at`, `codes`, `levels`), `chainMuxAt`, line ranges. |
| `video-driver/pal.ts`, `video-driver/videoStandard.ts` | PAL driver (timing, levels, zones, raster, board inputs, `drawFrame`) and the registry by board.json `videoDriver` name. |
| `video-driver/palReceiver.ts` | Composite PAL receiver (`createPalReceiver(config)` → `drawFrame(ctx, chain, generatorStage, ...)`), used by `pal.ts` `drawFrame` for chains with a `generator` timeline: 4fsc sampling on the board clock, sync separation, seam-aware fields (progressive = line-doubled), burst-locked U / V, ACC / AGC, luma notch, PAL delay line. |
| `audio-driver/audioDriver.ts`, `spectralInversion-cv11.ts`, `spectralInversion-v6.ts`, `r2rDac-phasor.ts`, `rcCharge.ts`, `audioDrivers.ts`, `audioStage.ts`, `audioWorklet.ts` | Audio driver contract (controls, signals, optional `generator`, `createProcessor()` → `step(from, to, duration, ends, bits, count, out)`: control segments at exact times, out = end + mean), the board audio drivers (CV11: SOMN / SOMI charge the hold capacitor C23, VOL gain; V5 / V6: SOM_INV selector into the R39 / C23 low-pass, SOM_DIR direct stereo / processed mono; both take the left input into the processed path; Phasor: `generator`, 6-bit PORTC DAC → 10 µF high-pass, full range = ±1, input ignored), the shared exact RC charge, registry by board.json `audioDriver` name (`none`); the AudioWorklet (`lab-audio-chain`, one per TV screen) running the source audio through every program on the screen's path in 4 exact-timing steps per context sample, controls laid on the audio clock by source cycle mod frame (a chain with a generator stage runs with no input, from silence); `lab/useLabAudio.ts` builds the Web Audio graph (player → Original gain; player → chain node → TV gain; without a player only generator chains) and posts each board's controls per snapshot; `defaultAudible(panel, lab)`: the first generator program's screen, else the Original. |
| `avr-emulator/mcu.ts` | MCU profiles by firmware.json `mcu`: AT90S1200 (flash 512 words, EEPROM 64, 3-level stack, ports B (8) / D (7), comparator PB0 / PB1, Timer0 overflow vector 2) and ATmega88 (flash 4096 words, SRAM 1K, EEPROM 512 with EEARH, ports B / C (7) / D, comparator PD6 / PD7, Timer0 CTC compare-A vector 14 / overflow 16, Timer1 OC1A PB1 / OC1B PB2, WDTCSR 16 ms); I/O addresses, `ioEnd` cleared at reset, quirks. |
| `avr-emulator/avrBoard.ts`, `eventLog.ts`, `ihex.ts` | `createBoard(BoardConfig, driver)`: avr8js core with the profile's timing (Timer0 overflow / CTC, Timer1 PWM waveforms from registers with TEMP 16-bit writes, TCNT1 write phase = end of the 2-cycle store), the board driver's output recorded on watched port / timer writes (`levelPair` period and origin converted to source time, written `writeDelayCycles` after the OUT), VCXO, audio controls, comparator / digital inputs from the driver, upstream mux replay (a `levelPair` passes on as its mean), history in `EventLog` typed columns (frame timeline = rotation, no sort), snapshots (generator timelines add `generator`, `clock` {period, origin}, `seam`). Intel HEX parsing. |
| `avr-emulator/labRuntime.ts` | `createLabRuntime(programs, driver)`: every board in one thread (headless parity checks); `LabSnapshot`, `RuntimeProgram`, `RunState`. |
| `avr-emulator/labWorker.ts` | Firmware worker: real-time loop, dispatches each step to a board once its upstream boards finished it, pairs all boards at the last completed step, feeds render ports. |
| `avr-emulator/boardWorker.ts` | One board per worker (one per program). |
| `video-driver/renderWorker.ts` | One per TV screen: draws its chain (program ids from the source) on an OffscreenCanvas; skips drawing while the panel's `IntersectionObserver` reports it off screen (`visible` message). |
| `videoSource.ts`, `sourceRaster.ts`, `media.ts` | Source handling: hls.js / native playback, `sources.json` + M3U playlists, still images, FFmpeg WASM conversion. |
| `App.tsx` | Source sampling, TV screens (one per program, by tvN), scope traces, toolbar, ☰ menu, drag-to-reorder sections. |
| `panels/` | `VideoPanel` (Original or a TV screen, NO SIGNAL countdown / overlay), `ScopePanel` (dynamic traces), `FirmwarePanel` (+ `FirmwareConfig`: flash image card, EEPROM editor), `FirmwareEmulatorPanel` (+ `FirmwareStatus`), `DocumentationPanel` (+ `Markdown.tsx`, `markdownParse.ts`), `AboutPanel`, `panelChrome`. |
| `SourcePresetSelect.tsx` | Memoized preset dropdown (about a thousand entries). |
| `scripts/make-test-cards.mjs` | Generates the test cards (`npm run test-cards`). |

## Sources

- Presets come from `web/public/config/sources.json` (served from `public/`, editable without a rebuild):
  `sources` (videos, HLS streams, still images; urls absolute or site-relative) and `playlists` (M3U / M3U8
  channel lists, fetched and read as they are, grouped by `group-title`).
- The **first `sources` entry is the default picture**, loaded exactly as if picked in the dropdown, unless ☰
  **Auto-load source** is off (`autoLoad`); a link loaded before in this browser (preset or typed, not a file:
  local storage `analog-video-lab:source`, saved by `setSourceLink`) opens instead. There is no
  built-in test card in the driver; with no source the Original panel shows NO SOURCE.
- ☰ **Auto-start emulators** (`autoStart`) starts the loaded firmware's programs once per page load, when the
  firmware (the one remembered in `analog-video-lab:firmware`, else `v41-encoder+decoder`) has loaded. Sound, Auto-load, Auto-start and the Scope panel's open state are `useStoredFlag` settings: local storage
  `analog-video-lab:{sound,auto-load,auto-start,scope}`, on unless stored as `off`.
- Still images (`.png`, `.jpg`, ...) are sampled once into the raster and repeated every frame.
- Changing the source (link, preset, file) first drops the sampled frame (App.tsx sampling effect, only when a frame
  was held): `postSource(null)` / `source` messages with `pixels: null` reach the lab worker, board workers
  (`setSource(null)`) and render workers, so screens, scope and firmware go back to the start-up default grey picture
  instead of keeping the previous source's last frame while the new one loads.
- A link or file is played once, by the Original panel's `<video>`; that element is also sampled for the firmware.
- The Original panel's `<video>` follows the ☰ **Sound** setting (`soundOn`, local storage `analog-video-lab:sound`, on by default; the player's mute button updates it through `volumechange`). With Sound on, when autoplay with sound is blocked it plays muted until the first click / key press on the page (`autoMutedRef`, ignored by the `volumechange` sync), and every new source tries with sound again.
- HLS uses hls.js with audio; after a fatal media error (undecodable audio, e.g. AAC in VS Code's Electron) that stream restarts video only (audio streams hidden in the TS segments); native HLS only without MSE. Local file conversion keeps audio as AAC where `canDecodeAac()`.
- Local files are converted in the browser with FFmpeg WASM to the raster size and frame rate; typed local paths open the file picker.
- Remote media must allow CORS or its pixels cannot be sampled; browsers cannot send playlist `#EXTVLCOPT` headers (origin, referrer, user-agent) or ClearKey DRM.
- Test cards (`public/media/test-cards/`): PAL test card (first `sources` entry, the default), EBU 100/0/75/0 bars, Philips circle (PM5544 style), 16:9 widescreen circle (PM5644 style, anamorphic and letterbox), FuBK style, grey scale + multiburst + PLUGE, crosshatch. Generated by `scripts/make-test-cards.mjs` (pure Node, 3×3 supersampling) except `pal-test-card.png`. Gratings use real frequencies for 720 pixels over the 52.6 µs active line (0.8–4.8 MHz on the Philips cards); circles are round for the display aspect. Recreate patterns only: no logos, photos or station names.

## PAL raster responsibilities

### 1. Source PAL raster

- Static bitmap is a repeated identical 720x576 frame source at 25 frame updates per second.
- Video frames are sampled at 625 PAL lines, 50 interlaced fields, 64 us per line.
- Generate 625-line field sync, equalizing pulses, vertical blanking and active video ond other required pal signals.
- support replace the PAL component with a different implementation if needed like NTSC, but not implement it directly in this skill
- Map source luminance into active PAL video windows.
- Preserve separate line and field identity: field 1 uses lines 1-312 and field 2 uses 313-625.
- X1 pin 20 receives the composite source/CVBS level: X1 is the board's input SCART connector and pin 20 its composite video input (hardware/v41/README.md). Do not confuse it with the 4051 input X1 (`pr`, black). The visual original panel shows the source raster, not scope data.

### 2. Encoder firmware boundary

- The original PAL raster feeds the encoder comparator/sync slicer and 4051 inputs.
- Execute the encoder Intel HEX in AVR8js or a WASM-replaced CPU core, that is fast to work in real time or allow step-by-step simulation for debugging and analysis.
- Capture every port write, Timer0, EEPROM and comparator read.
- The board wiring (board.json, `lab/wiring.ts`) maps port bits to board signals: the V41 mux select lines are
  PD3-PD5 (`muxA`-`muxC`), the CV11's PD2-PD4. A write to a port carrying select bits records a mux switch: the
  board signal on the selected channel (a `MUX` id), never the raw port value.
- Preserve firmware timing in CPU cycles. Every line section is 320 Timer0 cycles; every PAL line is 640 cycles at 10 MHz.
- The V41 4051 output is the encoded mux signal (code = PORTD & 0x38 -> board signal):
  - `0x00`: `video`
  - `0x20`: `invertedVideo`
  - `0x10`: `invertedBurst`
  - `0x08`: `black`
  - `0x28`: `sync`
- The encoder mux output is the source for the encoded scope trace and the decoder's video input (X1 pin 20).

### 3. Decoder firmware boundary

- Feed the encoded mux/CVBS waveform to decoder X1 pin 20 simulation/comparator input.
- Execute the decoder Intel HEX independently with a separate CPU core and EEPROM image.
- Execute the decoder Intel HEX in AVR8js or a WASM-replaced CPU core, that is fast to work in real time or allow step-by-step simulation for debugging and analysis.
- Capture decoder mux switches and reconstructed mux outputs.
- The decoder 4051 output becomes the decoded waveform and decoded frame raster.
- Never derive the decoded frame directly from the source raster. It must use decoder output codes and a PAL raster reconstruction stage.

### 4. Any firmware chain

- The same rules hold for every firmware.json: 1-5 programs, each a board fed by `source`, nothing (`none`: a
  generator board such as the Phasor), a TV screen (`tvN` = the program driving it) or another program id, each
  driving its own TV screen `tvN` (unique). A program's chain
  is the list of programs upstream of it (source first); its screen and trace are the clean composite through
  every chain stage, then its own. Never short-cut a stage.
- A generator board (board driver `generator`, e.g. `dac-phasor`) makes its whole composite: its screen is decoded
  from the voltage by `palReceiver.ts` (as a colour TV), never from the source raster; stages after it apply their
  mux on that composite.

## 4051 and analog responsibilities

- Firmware controls the mux select lines the board wires; do not infer image transformations in React state.
- The analog model converts mux signals (`MUX`: video, black, invertedBurst, invertedVideo, sync, levelDac, open)
  into PAL voltage levels. `levelDac` is a board DC level: board.json `dac` bits select its volts (V5 / V6 X3:
  `audioInvert`, `vcxoLocked` -> 0 / 0.33 / 0.71 / 1.04 V), carried in the timeline (`levels`). An open channel
  passes the input and is not valid video.
- The model must distinguish sync tip, back porch, burst, black, normal video and inverted video.
- Color burst phase is modeled separately from luminance when the implementation adds chroma.
- Comparator threshold is configurable and emulator-only until calibrated against a real board/scope.

### PAL model values (`video-driver/pal.ts`)

- 625 lines, 25 frames / 50 fields per second, 64 µs lines; levels: sync tip 0 V, blanking = black 0.3 V, peak white 1.0 V, burst ±150 mV.
- Horizontal timing (µs): front porch 1.5, sync 4.7, breezeway 0.6, burst 2.5, back porch 1.6, active video 52.6, right blanking 0.5.
- Equalizing pulses 2.35 µs, broad pulses 27.3 µs; burst blanking per ITU-R BT.470; VBI lines 6–22; picture lines 23–310 and 336–622 interlaced into 576 rows.
- Sync slicer at 0.15 V (midway sync tip / blanking), also V5 / V6 `syncLine`; `whiteLevel` comparator at 90 % white (0.93 V). Chroma of source chains is visual only (inverting stages invert the picture; an inverted burst flips a per-line hue error); the real 4.43 MHz subcarrier is not modelled for the source. Generator chains (Phasor) are decoded from their real subcarrier by `palReceiver.ts` (283.75 periods per line, 1135 samples).
- Source time axis: `cyclesPerSecond` = 10 000 000 (10 per µs); a board runs `cyclesPerSecond / clockHz` source cycles per CPU cycle.
- The driver declares the board signals it handles (`signals`): mux inputs and select, comparator pair (`syncComparatorPlus` / `Minus`), digital inputs (`syncLine`, `whiteLevel`), observed outputs (`clamp`, `dataWindow`, `scartSwitch`, `vcxoLocked`).

## AVR board emulation (`avr-emulator/avrBoard.ts`, `mcu.ts`)

- avr8js `CPU` per program, flash (profile size: AT90S1200 512 words, ATmega88 4096) programmed over erased `0xFFFF`; the MCU
  profile (by firmware.json `mcu`) holds sizes, ports, I/O addresses, timers, stack depth and timing quirks.
- EEPROM (profile size, 64 / 512 bytes) via `EEAR` (+ `EEARH`) / `EECR` / `EEDR`, 4-cycle read stall.
- Timer0 at CK with the overflow interrupt, or CTC (count 0..OCR0A, compare-A interrupt as it clears); a `TCNT0` write wins over the count of the writing instruction. Timer1 (ATmega88) fast PWM 14 / 15: OC1A / OC1B waveforms from the registers, read by board drivers (no per-cycle work).
- Interrupt response 4 cycles (2 added to avr8js); one more instruction after `SEI` / `RETI`.
- AT90S1200: 3-level hardware stack (4th push drops the oldest, counted); watchdog with 15 ms (ATmega88: 16 ms) base timeout resets the core (counted).
- `ACSR.ACO` = the driver's comparator for the board signals on AIN0 / AIN1, on the composite at the board's input at its own time; `PINx` bits of input pins come from the driver's digital inputs; every port write is counted.
- A board always runs with its own board.json wiring; firmware.json `pins` are checked against it (Firmware panel) but never rewire it.
- Each board has its own clock: crystal error ± 40 ppm VCXO pull (if the board wires `vcxoPull`), and a start phase per program index (123.45 / 7.77 from `firmware/v41-encoder+decoder/sim/harness.py`, then 61.3, 211.9, 33.1), so a downstream board must lock to its input. All share one source time axis; a board replays the mux switches of every upstream board up to its time (+1 cycle mux settling).
- Output history: four frames per board in `EventLog` typed columns; a snapshot takes every board at the end of the last step all of them finished, as typed-array timelines (`at`, `codes`, `levels`, plus `pair` for `levelPair`, and `generator` / `clock` / `seam` for generator boards), plus the audio driver controls (`audio`).
- Boards run one per `boardWorker.ts`, coordinated by `labWorker.ts`: a step goes to a board once its upstream boards finished it; at most 2 + chain depth steps in flight. `createLabRuntime` runs all in one thread (headless checks). A paused board's snapshot is its latched output (a level pair as its mean).
- Parity check after emulator changes: run V41 encoder -> decoder headless for 30 snapshots and compare timelines, CPU status and write counts with the previous build (bit-exact).

## Scope responsibilities

The scope is a page panel (header + body, left menu with a "Traces" group) and has one mode: the frame scope.
Single-line inspection is done by zooming the frame scope to one line (double-click a line); there is no separate line mode.

### Frame scope

- Show one continuous horizontal PAL frame waveform: 625 lines x 64 us, approximately 40 ms.
- Do not display a video image or a raster in the scope.
- One trace per signal, selectable in the left menu: Original plus one per TV screen (label = the screen title, `outputName`; colours in screen order), drawn while its program outputs valid video.
- TV screen traces come from the mux timelines of their chain (`driver.signalAt(chain, …)`); the original trace comes from source PAL raster luminance.
- Line zones (sync tip, burst, back porch, active video, ...) are shaded per line; line boundaries are marked.
- Mouse hover reports frame offset (ms), PAL line, position in the line (us), line type (`lineZoneName`), line zone (`LineZone`) and the voltage of each visible layer.
- Axis edge labels show the start and end of the visible view as line + position in line (e.g. `Line 250 · 0.00 us` ... `Line 250 · 64.00 us`).
- Horizontal zoom ranges from the whole frame to a single line; the mouse wheel zooms around the pointer, a two-finger pinch around the point between the fingers.
- Drag on the trace (left button or one finger) pans; double-click or double-tap zooms to the full line under the pointer. Canvas input uses pointer events (`touch-action: none`).
- A range bar under the trace has two draggable knobs (left / right edge of the view); dragging the window between them pans, pressing the track centres the window there; a "Full frame" button resets the view.
- Line numbering and field sync must remain stable across zoom/pan.
- Header: `panel-maximize` (▢ / ❐, left of `panel-close`) toggles `.scope-panel.maximized` (position fixed, inset 0,
  flex column; the canvas grows with `fillHeight`, its height attribute set from `clientHeight` by the
  ResizeObserver); Esc restores.
- CPU: the canvas draws only while an IntersectionObserver sees it on screen (`onScreen` in the draw effect's
  deps, so it redraws when it comes back); App builds no traces while the scope is closed.
- Readout (`scope-axis`): edge labels, then fixed-width cells (time, line, position, zone, one per trace voltage
  and audio level; values right-aligned in `ch` widths, tabular numbers) that wrap on narrow screens.
- Left menu *Show* group: **Show video** (default on; off hides the video traces and their voltage cells) and
  **Show audio**.
- Audio (left menu *Show* → **Show audio**, offered when a trace has `audio`: firmware with an audio driver and
  a video source): `readAudio(id)` from `lab/useLabAudio.ts` (an AnalyserNode per panel, before its mute gain,
  fftSize ≥ one frame of samples) gives the latest samples; the last frame (40 ms) is laid over the frame on the
  same time axis, 1 px in the trace colour. Video + audio: the volt scale becomes −1.5 V .. 1 (canvas 560 px
  instead of 280), audio full scale spans −1.5 to −0.5 V (centre −1 V); video or audio alone: 0..1 V, 280 px
  (audio centred at 0.5). The audio readout is 1 Vpp (sample × 0.5 V).


## Real-time firmware performance

- Maintain one persistent AVR board per program of the loaded firmware (1-5), each in its own worker.
- Use `avrInstruction(cpu)` as the execution unit; `cpu.tick()` only when an interrupt is pending (no avr8js clock events are used). Clock scale and watchdog limit are cached and updated on VCXO-port / `WDTCR` writes.
- The comparator reads `driver.inputVoltageAtCycle` (allocation-free, reused stage arrays) on every `in ACSR`.
- Step cores in bounded batches, not a full 625-line run inside one React render.
- Target the PAL cadence: 625 lines x 640 cycles x 10 MHz = 40 ms line/frame time.
- Decouple CPU simulation from UI rendering.
- The firmware worker ticks every 16 ms, adds elapsed time (capped at 100 ms) × 10 000 cycles/ms and steps at most one frame (400 000 cycles) per tick; a tick later than 34 ms is a dropped UI frame.
- Presentation uses `requestAnimationFrame` on the main thread (source sampling, ack) and OffscreenCanvas render workers.
- Defaults:
  - sources sampled at most at 25 fps (PAL frame rate) and the UI refresh rate;
  - UI refresh rate selector 50, 25 (default), 15, 10, 5, 1 fps.
- UI FPS throttling changes rendering cadence, not CPU frame state.
- Firmware cores should continue to execute in real time independently of image rendering.
- If CPU batches fall behind, report a dropped-cycle or dropped-frame counter instead of hiding lag; skip the excess (never carry a growing backlog that keeps the worker saturated).
- Web workers are preferred for AVR stepping and PAL event generation.
- Main thread should receive snapshots and canvas-ready buffers only.
- The UI acknowledges each snapshot after drawing it; the worker never queues snapshots faster than the UI draws.

## UI responsiveness

- Page toolbar: preset dropdown (loads on selection) on the left, **Load Url** (opens the link box `[Load][input][×]`: any URL or local path; Esc / × closes it), **Open** (local video file; files can be dropped anywhere on the toolbar; Cancel in the converting box), and **Start / Reset Emulators** (starts every program of the loaded firmware; once started, resets them all; pausing is per program in the Firmware Emulator panel) on the right. Top-bar status messages fade out after 5 s; on phones the status is a toast under the top bar.
- Sections are page panels that can be closed (reopen from the ☰ menu) and reordered by dragging their header: videos, Firmware, Firmware Emulator, Scope. The ☰ menu also opens **Documentation** (`panels/DocumentationPanel.tsx`, lazy loaded, full-height overlay, one at a time with About: discovered at build time with `import.meta.glob` – every `hardware/*/*.md` and `firmware/*/*.md` (`?raw`), pictures under those folders and `docs/img` (`?url`), and the `board.json` / `firmware.json` manifests (JSON) – so new board or firmware folders appear with no code change; left menu grouped Hardware (boards running the most firmware first) / Firmware (by board, then most programs), README first then the folder's other Markdown files, plus the open file's h2 sections; a header above the text from the manifests: description, board -> its firmware, firmware -> its programs' boards, each program's input -> output (outputName), MCU, clock, video / audio driver; the text scrolls by hand, white on dark; `vite.config.ts` sets `server.fs.allow: ['..']`; links to these files or to a board / firmware folder switch the panel, other repository paths open on GitHub, pictures full size, unsafe schemes render as text; heading ids get the prefix `doc-`) and **About** (`panels/AboutPanel.tsx`, also opened by clicking the top-left logo; full-height overlay: dancing logo, faster on hover; credits scrolling in green, scrollable by wheel / drag / touch, hover pauses; Esc closes; no auto-scroll with reduced motion). The credits (`CREDITS` in AboutPanel.tsx) summarise the READMEs: the lab, the V41 box (TV Cabo), V5 / V6 (Cabovisão and TV Cabo), the CV11 box (Cabovisão), the original decoders (V41 by Luis "Gremlins"; CV11 HEX + reconstructed source), this project, built with, license, preservation note; keep them in step with new boards / firmware.
- The Firmware panel (`panels/FirmwarePanel.tsx`, body hidden by default behind ▼ / ▲) lists every firmware folder (Available firmware); selecting one shows its description and per program: id, input -> tvN (title), MCU, clock, drivers, files, a Board selector (every board; *firmware default* marked), a pin table (firmware.json vs board.json vs MCU: ✓ / ⚠ / ✗ / not used) and the board signals with their handler (emulator / video / audio). **Load firmware** loads it on the chosen boards (warnings allowed, errors block); then Loaded -> Flash images (per program: firmware.json file or upload) and EEPROM Load / Edit (one editor per program: compact hex dump, Intel HEX collapsed by default, apply to the running AVR).
- The Firmware Emulator panel holds one run / pause button per program and Reset in its header, and a ▼ / ▲ toggle for its status area (hidden by default) with a left menu: Running status (Runtime, CPU stats).
- Runtime shows the firmware frame rate, dropped UI frames, dropped CPU cycles and mux switches per frame per program, plus the UI refresh rate selector: 50, 25, 15, 10, 5, 1 fps.
- Static bitmap uses the same frame pipeline as video but repeats one frame.
- Video conversion remains browser-local with FFmpeg WASM.
- TV screen canvases are drawn by render workers from the latest firmware snapshot and do not block firmware execution.
- Scope canvas redraw is rate-limited and optional; waveform layers can be paused independently.
- CPU stats (registers, SREG, ports, mux input) update at UI FPS, not CPU instruction frequency, and only while shown:
  FirmwareEmulatorPanel `onCpuStats` → `useLabRuntime({ cpuStats })` → labWorker `details` → board `snapshot` with
  `status` (otherwise `BoardSnapshot.status` is null and nothing is taken). Runtime / CPU views render only while open.

## Display responsibilities

- Original panel: source raster, static image or converted video frame, with a cross at the scope cursor point (`.raster-cursor`: white lines, `mix-blend-mode: difference` = inverse of the picture). TV screens with a running program show it too, at `driver.screenPosition(line, u, displayMode)` (raw: all lines / whole line; tv: picture lines / active video; nominal position, no roll or H drift).
- One TV screen per program (tv1..tv5 order, title from `outputName`, e.g. Encoded / Decoded), the mux output of its chain; never derived from the source raster directly. The video row has min(3, 1 + screens) columns.
- Output panels: TV (visible picture) / Raw (all 625 lines incl. sync, burst, VBI, interlaced) and Color / B&W toggles; ↗ expands a panel to the row (4:3, fitted to the window); ⛶ (or double-click on an output screen) puts the panel's `.screen` in browser full screen (`requestFullscreen`, button hidden without `document.fullscreenEnabled`).
- NO SIGNAL means the program did not select a connected mux input; NO SOURCE means no source is loaded.
- TV view is a receiver model (`checkSync` in `pal.ts`): sync pulses are checked against PAL (a constant line phase is accepted). Non-standard V sync rolls the picture; lines without a standard H sync are shifted by a random walk, a 4.7 µs line sync found off its place within ±8 µs (`LINE_DISPLACED`, offset in `SyncLock.offsets`) is followed instead (the drift is pulled towards that offset: steady shifted blocks, no per-frame jitter, e.g. V41 encoder v2) (recaptured ×0.6 per good line and snapped to 0 below
0.005 µs: a non-zero shift makes `drawFrame` recompute the row's column tables, which made the CV11 decoded screen
~50% slower until the snap); `drawFrame` returns the `ReceiverLock`. Without vertical lock the panel shows a 10 s countdown, then a semi-transparent NO SIGNAL overlay with **Ignore, show anyway**. Raw view is never moved.
- Format overlay reports the source (preset group and name, kind, host, raster size) for original; PAL 625/50i/720x576 for simulated outputs.

## Firmware status

- CPU stats show one column per program (two per row), headed by MCU, clock, board and screen:
  - PC, opcode, cycle count
  - hardware stack depth / deepest / overflows (profile depth)
  - clock error (crystal + VCXO pull), watchdog resets
  - Timer0, TIFR and TIMSK, EEAR / EEDR
  - SREG flags, 32 general registers
  - the mux channel the select lines pick and its board signal
  - every MCU port (from the profile) with DDR; bits named by the board's signal (tooltip: description, the firmware's expected signal; mismatches outlined)
  - port write count and VALID / NO VALID VIDEO state
- Runtime shows firmware frame rate, UI refresh rate selector, dropped UI frames, dropped CPU cycles and mux switches per frame per program.
- No firmware-specific names in the UI: everything comes from firmware.json (names, outputName, mcu, clockHz) and board.json (signals, descriptions, video / audio drivers).
- Status values are snapshots, never per-instruction unless a debug mode is explicitly enabled.
- EEPROM editors (compact hex dump by address, firmware-agnostic, size from the MCU profile; or the Intel HEX text, collapsed by default) can be applied to the running AVR; a new flash HEX reprograms and resets that board (its EEPROM is kept).

## Validation

- Verify IHEX parsing, checksums and EOF.
- Verify encoder and decoder EEPROM independently.
- Run keyed/standard/mismatched EEPROM matrices against repository Python tests.
- Test static image as repeated PAL frame, 1 PAL frame, 625-line frame and 50-field sequence.
- Verify scope readouts at a known line (e.g. line 250) against known firmware mux event output.
- Verify PAL sync, equalizing, field sync, burst and active-video positions.
- Verify no scope/encoder/decoder image bypasses firmware output.
- Test UI-only FPS 1, 10 and 25 against same CPU rate.
- State explicitly: emulator-only, not real-hardware analog validation.

## Development conventions

- From `web/`: `npx tsc -b` and `npm run lint` (oxlint) must pass; `npm run build` for production, `npm run test-cards` for the cards.
- TypeScript strict with `verbatimModuleSyntax`, `erasableSyntaxOnly`, `noUnusedLocals`. Component files export only components (fast refresh); shared helpers go in plain `.ts` modules.
- Keep CPU cores and per-pixel work off the main thread; pass typed arrays and transfer buffers; no per-pixel allocations in `drawFrame` or the scope; memoize large lists.
- Verify UI changes in a browser (headless Chromium is fine); measure performance on a production build, not React dev mode.
- Firmware behaviour stays validated by the Python tests next to the firmware (`python3 firmware/v41-encoder+decoder/tests/run_tests.py quick`).

## Hardware and firmware folders

Structure rules (keep them when adding, moving or renaming anything under `hardware/` or `firmware/`):

- `hardware/`: `README.md` (index: one row per board), `board.schema.json`, and one folder per board
  (`hardware/<id>/`, the folder name is the board id). Every board folder has a `README.md` (parts, MCU pin table with
  the `board.json` signal names, connections, 4051 inputs with codes and signals, clamps, files; everything in
  `board.json` must also be in it; say what was read from pictures or inferred) and a `board.json`: `id`, `name`,
  `description`, `boardDriver` (registered in `web/src/board-driver/boardDrivers.ts`: `mux-4051` on the 4051 boards,
  `dac-phasor` on the Phasor), `videoDriver` (registered in `web/src/video-driver/videoStandard.ts`: `pal`), `audioDriver`
  (registered in `web/src/audio-driver/audioDrivers.ts`: `spectralInversion-cv11` on the CV11,
  `spectralInversion-v6` on the V5 / V6, `r2rDac-phasor` on the Phasor, `none` on the V41) – the drivers model the board's circuits, so they
  belong to the board, not the firmware; a firmware run on another board gets that board's drivers; all boards of
  a firmware must share the video driver –, `video` {input, output}, `audio` {input, output} (only boards that switch or make audio: CV11, V5,
  V6, Phasor), `pins` [{pin, port, signal (camelCase), dir in|out|clock,
  description}] for every wired MCU pin, `mux` (4051 boards) {part, select [signals for A, B, C], inputs [{channel, code,
  signal, description, dac? {bits [pin signals, LSB first], volts [2^bits]}}]}. Boards are standalone (no inheritance) and carry no MCU model or clock. Mux signal
  names are the video driver's `MUX` keys (video, black, invertedBurst, invertedVideo, sync, levelDac = a board
  DC level described by `dac`, V5 / V6 X3); `code` is the
  port value that selects the channel through the board's select wiring. Every board pin and mux signal must be
  handled by the emulator (crystal, `vcxoPull`), the board driver (mux select, DAC bits), a video driver (`signals`) or an audio driver; the Firmware panel
  shows the handler of each.
- `phasor` (Linus Åkesson's Phasor demo board, read from his ASCII schematic `firmware/phasor/schematics/schematic.txt`):
  ATmega88 at 17.73447 MHz (4 × fsc), no video input, no mux: PD0-3 `videoDacA0..3`, PD4-7 `videoDacB0..3`, PB2
  OC1B `videoEnableA`, PB1 OC1A `videoEnableB`, PC0-5 `audioDac0..5`. Its firmware folder `firmware/phasor/` keeps
  the author's name (not `<board>-<name>`), with `input: "none"`, `hex: "firmware/flash.hex"` (no `asm`: avr-gcc
  sources) and the generated `phasor-eeprom.hex`. The firmware: Timer0 CTC every 227 cycles (one interrupt in five
  served = 1135-cycle lines, TCNT0 read removes the latency: must read 17..24), Timer1 mode 14 TOP 3, OCR1A/B 1,
  TCNT1 rewritten once per field; progressive 313-line fields (2 µs equalizing, 30 µs broad); burst = PORTD
  `0x22`/`0x33`/`0x44` every cycle; sound one PORTC sample per line. Emulated hues within ~25° of the YouTube capture
  (`sFCxV5PsusQ`); ~30 ms of CPU per 40 ms frame on the dev VM (about 22 fps in the browser there).
- Boards today: `v41` (original), `v5` and `v6` (V41-compatible: same port -> signal names except the 4051 select,
  wired in reverse order and named after the 4051 pin it drives (PD5 `muxA` = SEL1 -> A, PD3 `muxC`) but with the
  same mux codes, so the pin check accepts V41 firmware's PD3 `muxA` / PD5 `muxC` there (mux select lines are
  equivalent when every mux signal of the firmware's own board has the same port value on the chosen board),
  plus audio PB5 / PD0, LM393 inputs PD1 / PD2 and a 2-bit resistor DAC from PB5 / PB7 on 4051 X3), `cv11`
  (different design: no VCXO, 4051 on PD2-PD4, clamp switches on PD6, audio on PB2-PB4). V5 / V6 / CV11 were
  read from schematic pictures; on all three the white level (Q12 / Q13 peak detector on C3) only clamps the
  inverted video, it is not a 4051 input. Operators (Portuguese cable TV): V41 for TV Cabo only; V5 and V6 for
  Cabovisão and TV Cabo; CV11 for Cabovisão only (firmware: V41 decoder = TV Cabo, CV11f = Cabovisão, overlay =
  lab only; each `firmware.json` description names it). The V5 / V6 second MCU footprint IC8_V6 had another pin
  mapping, for a V6 Cabovisão firmware (not kept, not described in board.json). Cabovisão scrambled the audio as well as the video
  (hence the V5 / V6 / CV11 audio pins); the lab models their video and plays their audio: with a firmware that
  has an audio driver, the Original and each TV screen whose path has one get an **Audio / Muted** button (next to
  Color / B&W; one panel heard at a time: Original by default, unmuting a panel mutes the others, the choice kept in local storage `analog-video-lab:audible`; ☰ Sound = master, it mutes the player feeding the graph).
  Do not resample between stages (a 48 kHz hop delays ~25 µs, near a half line, and breaks the decoder's
  cancellation): one worklet runs the whole path, 4 steps per context sample with exact switch times (each
  step gets its control segments from the board timeline; the driver integrates the RC analytically: charging
  towards a linear target, mean + end value), stages chained at the step rate; then a 16 kHz 4th-order low-pass
  and the mean of each sample's steps. Rounding switch times to 4× samples gave tones at 4.5 kHz ± f; 32×
  oversampling fixed it at 7% of a core, exact timing costs 3–4%; 1 step/sample (48 kHz) loses level and aliases.
  Idle chains: `{ type: 'active', on }` per node; on = scope shows audio (ScopePanel `onShowAudio`) or (☰ Sound and
  the screen heard); off = silence, no processing, no controls posted.
  The processed path takes the left channel (both outputs); a direct path keeps stereo. Driver processors are
  classes (state in fields: closures over `let` numbers were slower).
- Audio scrambling = spectral (frequency) inversion around the line frequency, 15.625 kHz (board.json `audioDriver`
  `spectralInversion-cv11` / `spectralInversion-v6`): the audio is switched between a normal and an inverted (LM358) copy every half line
  (32 µs), i.e. multiplied by ±1 at the line rate, then low-pass filtered; the same switching descrambles. Two
  board drivers, because the circuits differ: the CV11 has two on/off switches (SOMN, SOMI: normal / inverted /
  hold) and a gain switch (VOL); the V5 / V6 a selector (SOM_INV: one copy always connected) and a bypass
  (SOM_DIR). `audioInvert` ≠ `audioInverted` and `audioDirect` ≠ `audioNormal`.
  - CV11 (`CV11f.hex`, reconstructed as `CV11f.asm`, run in the emulator): `r29` = PORTB image, reset value `0x14` (VOL PB4 +
    SOMI PB2); coded mode = `r19` bit 4 (also clears VOL and SOMI); the Timer0 ISR (every 320 cycles, reload
    `0xC3` nominal) closes SOMI (PB2) or SOMN (PB3) on alternate half lines (`r19` bit 0, flipped by the main
    loop) for a short pulse ended at a fixed TCNT0 (`0xCD`–`0xD1`): 31.25 kHz sampling with alternating sign.
    PD6 drives the clamp switches (IC1D, Q9 to black; Q14 inverted video to white), not a data window.
    Audio circuit (hardware/cv11/schematic.png): SOMN -> IC1A (audio), SOMI -> IC1B (audio inverted by IC4B,
    R40 / R41 47K) -> R39 3.3K -> hold capacitor C23 5.6 nF (τ 18.5 µs: a pulse charges it, open switches hold
    it) -> R37 22K -> IC4A (R33 4.7K / R34 1K: gain 5.7; VOL closes IC1C, R38 180R across R33: gain ~1.3).
    Decoder: uncoded = SOMI + VOL on (inverted, low gain), coded = VOL off (+13 dB for the short samples).
    Our encoder keeps VOL on, so encoder + decoder is about unity (1 kHz −2.4 dB, flat 300 Hz-10 kHz).
    The decoder's SOMI / SOMN pulses: 2.1-18.2 / 34.1-50.2 µs; the encoder's: 2.0-11.4 / 34.0-43.4 µs.
  - V5 / V6 (schematic): IC6A inverts SOM_CODIF (SCART audio in); 4053 X (A = SOM_INV PB5) picks normal /
    inverted -> RC low-pass -> IC6B -> SOM_OUT; 4053 Y / Z (B, C = SOM_DIR PD0) send the direct audio or
    SOM_OUT to the SCART outputs. R45 pulls SOM_DIR down on the V5 (marked *Retirar*) and up on the V6. With their
    Cabovisão firmware the V5 / V6 scrambled the audio like the CV11 (user's information); that firmware is not
    available, so V5 / V6 audio is untested; `spectralInversion-v6` handles `audioInvert` / `audioDirect`.
    V6 schematic (hardware/v6/README.md "Audio path"): SOM_CODIF = AIL+MONO (X1 pin 6) via C21; 4053 X0 = it, X1 =
    IC6A inverted; R39 3.3K / C23 5.6 nF; R37 / R3500 10K, C20 10 nF (+ to GND), C22 10 nF to IC6B's − input;
    IC6B R33 24K / R34 1K (gain 25 at LF, ~1.65 at 10 kHz); Y0 / Z0 = AIL / AIR direct, Y1 / Z1 = SOM_OUT (mono).
    The lab models only R39 / C23 at unity gain (gain 25 would clip line level: doubtful values), and does not
    model pull resistors (an undriven SOM_DIR reads 0 = direct, wrong for the V6's R45 pull-up).
  - V41 encoder / decoder / overlay on a V5 / V6: `DDRB = FC` with PB5 never set (audio never inverted),
    `DDRD = 38` (PD0 input), so R45 decides: original audio on the V5, filtered normal audio on the V6;
    scrambled audio is not descrambled. On a V5 / V6 board (Firmware panel board override) they play through the
    board's `spectralInversion-v6` driver (direct audio: pull resistors are not modelled).
- Reading the boards and HEX-only firmware: the EAGLE 4 `.sch` / `.brd` files are binary, so read the
  schematic pictures; zoom by cropping with ffmpeg (no PIL here), e.g.
  `ffmpeg -i in.png -vf "crop=w:h:x:y,scale=2*w:2*h:flags=neighbor" /tmp/out.png`, then view the crop.
  There is no avr-objdump (only avra): disassemble an AT90S1200 HEX with a small ad-hoc Python decoder
  (ldi / out / in / sbi / cbi / sbrc / sbrs / rjmp / rcall / br* / ALU ops) kept in `/tmp`, never committed.
  Note in the README what was read from pictures or a disassembly rather than run or measured. A commented
  source reconstructed from a disassembly is committed only when avra rebuilds the original image from it;
  the folder's `tools/build.py` then checks it word for word and never rewrites the original HEX (CV11f).
  To learn a firmware's timing, run it headless (`createLabRuntime`) and read its mux timeline (writes per
  line, relative to 0H at 1.5 µs from the line start) instead of counting cycles by hand. Firmware checks that
  worked for CV11 (scripts in `/tmp`, not committed): decoded vs source with `palDriver.signalAt` over the
  chain's timelines; the TV lock with `palDriver.drawFrame` on a stub canvas context (it returns `{vertical}`);
  pulse widths by scanning `signalAt` below the sync slice; lock loss by `rt.loadFirmware(id, hex)` with a
  tiny pass-through program (DDRD out, PORTD 0, loop) and back; several `startPhase` values per board.
  AT90S1200 has no `LPM` (no flash tables): select per half line with a chain of 16-bit `subi`/`sbci`
  region checks (`brcs` reaches only ±63 words: use `brcc PC + 2` + `rjmp` in a macro). A browser page keeps
  the firmware it loaded: rebuild the lab (`vite build`), reload the page and load the firmware again.
- CV11 coded signal (`firmware/cv11-encoder+decoder/`, CV11f decoder + new `cv11-encoder.asm`): picture lines
  24-310 / 337-622 inverted from +9.9 to -0.5 µs (decoder re-inverts +10.1 to -0.8 µs, black gaps around), a
  second group of 5 broad pulses on half lines 32-36 (field 1, 32 half lines after the field sync: `r23` =
  `0x25` enters coded mode) and 658-662 (field 2), audio SOMI at line start / SOMN at mid-line on both boards.
  The decoder regenerates the field sync (3.1 µs equalizing pulses: the TV model accepts 1.8-3.4 µs), blanks
  lines 14-23 / 310 / 327-336, and drops back to pass through on the 8th field without either broad group
  (tested). It only samples the input at -0.1..+0.4 µs (sync edge) and about +20 µs (broad pulses), so the
  encoder also removes the equalizing pulses and whites out lines 14-23 / 327-336 (no sync): the encoded TV
  view rolls with the unchanged TV model.
- V41 encoder v2 (`encoder.tpl` -> `firmware/v41-encoder+decoder/encoder-v2.asm`, 511/512 words, same cycle
  timing as v1 on every line, key kept: mask computed inline in `nextline` (`kmix`..`kmixe`, in `datab`), r5 =
  `zonaS`): on picture lines with line bit 4 set (blocks of 16) the 4.7 µs sync starts 2.4 µs early (`zonaB2`
  = sy at +22 cycles, set by `nextline`; `leu1` writes `zonaS` = black at +69), as in a raw capture of the
  original TV Cabo signal (PROTOCOL.md §3.1). The V41 decoder's two sync windows
  (`osci`..`oscf`, then `ler2` 24 cycles later; `subi ace,24`) make exactly 2.4 µs the accepted offset.
  Measured in the emulator: a pulse ending before the first window makes the decoder flip its half-line phase
  in PAL mode (never codes); one starting >= 3.5 µs early leaks into the decoded picture; one covering the
  first window but ending before the regular edge drifts the decoder 0.1 µs/line. An early-interrupt variant
  (mid-line `ace` + `TIMER` fix after) needed `TFIX = shift - 3` (the TIMER write cycle does not count).
  The Python sim assembler has no `PC+1`: use labels.
- `firmware/`: `README.md` (index: folder, board, one line), `firmware.schema.json`, and one folder per firmware
  named `<board>-<name>` for board-specific firmware (`v41-encoder+decoder`, `cv11-encoder+decoder`;
  `overlay` predates the rule). Every firmware folder has a `README.md` (the only document for it: how it
  works, build, tools, tests, status, and a Manifest section with everything in `firmware.json`: per program
  board, MCU / clock, input -> output, files, mapped ports; the drivers are in the board's README) and a `firmware.json`: `name`, `description`,
  `firmware` (1-5 programs, one AVR emulator and one TV screen each) [{id, name, board (default board id), input
  (`source` = the Original picture, a TV screen `tv1`..`tv5` = the program driving it, or another entry's id),
  output (its own TV screen `tv1`..`tv5`, unique; ids may not be source / tv1..tv5), outputName (the title of its
  TV screen and scope trace, e.g. Encoded / Decoded / Overlay), mcu (== the source's `.device`, an MCU profile in `web/src/avr-emulator/mcu.ts`), clockHz, pins {port: board signal} (only
  the ports the program uses), asm (optional: omitted for HEX-only firmware), hex, eeprom (HEX or null =
  erased; the lab loads both from these paths)}]. Sources, `tools/`, `sim/`, `tests/` live inside the folder; a folder with sources has
  `tools/build.py` (reads `firmware.json`, assembles with avra, writes the flash HEX and a full EEPROM image,
  LF line ends, by-products in a temp folder).
- Moving or renaming: `git mv`, then update every path (READMEs, skill, `.gitignore`, tool docstrings, comments
  that name the folder). The Documentation panel, the Docker build and the Pages trigger use wildcards
  (`hardware/*`, `firmware/*`), so new or renamed folders need no change there.
  The firmware sources are UTF-8 (`encoder.tpl` -> `encoder-v2.asm` via `gen_encoder.py`, `decoder.asm`); keep them
  UTF-8 with their line ends (the Python sim still reads legacy Windows-1252 sources as a fallback).
- Validate after changes: both schemas (jsonschema; system pip is externally managed, so use a venv, e.g.
  `python3 -m venv /tmp/jsv && /tmp/jsv/bin/pip install jsonschema`), board ids == folder names, unique pins / signals / ports
  per board, every mux `code` == the channel bits through the select ports, every firmware `pins` entry
  matches its board, every `input` is source / tvN / another entry's id and every `output` a unique tvN, `mcu` == `.device`,
  referenced files exist, `tools/build.py` reproduces the HEX files
  byte for byte, and every relative Markdown link and anchor resolves (GitHub slugs keep `_`, e.g.
  `#why-encodertpl-and-gen_encoderpy`).
- The lab reads these manifests (`web/src/lab/`): the Firmware panel lists every firmware folder; loading one
  uses its programs' `board`, which the user can change per program. A board always runs with its own wiring;
  a firmware whose mapped ports carry other signals on that board loads with warnings (e.g. V41 firmware runs
  unchanged on V5 / V6, not on CV11). Errors (unknown board / MCU / driver, invalid inputs / outputs, more than
  five programs) block loading.

## Deployment

- `web/Dockerfile`: build context = repository root (copies `web/`, `docs/`, `hardware/`, `firmware/` minus `firmware/*/{sim,tests,tools}`; root `.dockerignore`); Node 22 build stage (`npm ci`, `npm run build`) and runtime running `server.ts` with `tsx` (Express: `dist/`, SPA fallback, `/healthz`, `PORT` default 8080).
- `deployment/`: `docker-build.sh`, `docker-run.sh`, `docker-compose.yml` (image and container `analog-video-lab`, context `..`, dockerfile `web/Dockerfile`), `docker-push.sh` (buildx, default `PLATFORMS=linux/amd64`, pushes to `ghcr.io/chaveiro/analog-video-lab`, `GITHUB_TOKEN` login, `TAG` / `ALSO_LATEST` / `PLATFORMS` overrides, OCI source label).
- GitHub Pages: `.github/workflows/pages.yml` builds `web/` and publishes `dist/` to <https://chaveiro.github.io/Analog-Video-Lab/> (runs on pushes touching `web/`, `docs/`, `hardware/`, `firmware/`); Vite `base: './'` and relative asset paths make one build work at a root and under a subpath.
- Run anywhere: `docker run -d --name analog-video-lab -p 8080:8080 --restart unless-stopped ghcr.io/chaveiro/analog-video-lab:latest`; local build: `docker compose -f deployment/docker-compose.yml up -d --build`.
- Custom presets in a container: mount `sources.json` at `/app/dist/config/sources.json`.

## Completion rule

Do not mark the signal laboratory complete until a real source frame has traveled through encoder firmware to encoded mux/CVBS, then through decoder firmware to a decoder output raster (the default V41 encoder + decoder firmware), and every TV screen, scope trace and the firmware status come from the same synchronized frame state. Any other firmware.json chain must follow the same path through its own boards.
