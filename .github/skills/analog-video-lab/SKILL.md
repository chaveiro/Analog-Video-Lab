---
name: analog-video-lab
description: "Use when recreating or extending the Analog Video Lab (web/): a browser PAL signal laboratory that runs the AT90S1200 encoder/decoder firmware in real time. Covers AVR firmware execution in workers, PAL frame generation through a replaceable video driver, 4051 mux routing, encoded/decoded CVBS paths, X1 pin 20 input, the frame scope, sources (test cards, images, files, HLS, M3U playlists via sources.json), the Firmware Emulator panel (CPU stats, HEX, EEPROM), performance throttling and Docker deployment."
---

# Analog Video Lab + Encoder/Decoder

## Repository and documentation

- Repository: <https://github.com/chaveiro/Analog-Video-Lab>. Published image:
  `ghcr.io/chaveiro/analog-video-lab`.
- Layout: `firmware/v41-encoder+decoder/` (decoder.asm original, encoder.asm, encoder.tpl, key.inc, README.md, PROTOCOL.md + `img/`
  (coded-signal protocol and its figures), `tools/` = build, keytool,
  encoder generator, figure generator, `sim/` + `tests/` = Python AT90S1200 emulator and closed-loop tests), `firmware/overlay/`,
  `firmware/cv11-encoder+decoder/` (HEX only), `hardware/` (one folder per board: `v41/` with the board photo, `v5/`,
  `v6/`, `cv11/`), `docs/img/` (README screenshot), `web/` (the lab), `deployment/` (Docker). Folder rules: see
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
- Treat `firmware/v41-encoder+decoder/encoder.asm` and its Intel HEX as the generated encoder.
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
| `video-driver/videoDriver.ts` | Driver contract (`VideoStandardDriver`) and standard-independent helpers: 4051 mux chain, mux timelines, line ranges. |
| `video-driver/pal.ts`, `video-driver/videoStandard.ts` | PAL driver (timing, levels, zones, raster, `drawFrame`) and the selected driver. Replace here for e.g. NTSC. |
| `avr-emulator/avrRuntime.ts`, `avr-emulator/ihex.ts` | AT90S1200 boards (avr8js core, EEPROM, PORTD event capture, snapshots; encoder PORTD writes feed the decoder's X1 pin 20 video input); `createFirmwareRuntime` runs both in one thread for headless use. Intel HEX parsing. |
| `avr-emulator/signalWorker.ts` | Firmware worker: runs the encoder board in real time, drives the decoder worker (at most two steps ahead), pairs both boards' states into snapshots (with ack back-pressure) and feeds the render workers. |
| `avr-emulator/decoderWorker.ts` | Decoder board in its own worker (started by `signalWorker.ts`), one step behind the encoder, in parallel. |
| `video-driver/renderWorker.ts` | One per output panel: draws encoded / decoded frames on an OffscreenCanvas. |
| `videoSource.ts`, `sourceRaster.ts`, `media.ts` | Source handling: hls.js / native playback, `sources.json` + M3U playlists, still images, FFmpeg WASM conversion. |
| `App.tsx` | Shared state, source sampling, worker wiring, toolbar, ☰ menu, drag-to-reorder sections. |
| `panels/` | `VideoPanel` (output canvas, NO SIGNAL countdown / overlay), `ScopePanel`, `FirmwareEmulatorPanel` (+ `FirmwareConfig`, `FirmwareStatus` content), `DocumentationPanel` (+ `Markdown.tsx` renderer, `markdownParse.ts` parser), `AboutPanel` (credits roll and the `DancingLogo`, also the top-left logo), `panelChrome`. |
| `SourcePresetSelect.tsx` | Memoized preset dropdown (about a thousand entries). |
| `scripts/make-test-cards.mjs` | Generates the test cards (`npm run test-cards`). |

## Sources

- Presets come from `web/public/config/sources.json` (served from `public/`, editable without a rebuild):
  `sources` (videos, HLS streams, still images; urls absolute or site-relative) and `playlists` (M3U / M3U8
  channel lists, fetched and read as they are, grouped by `group-title`).
- The **first `sources` entry is the default picture**, loaded exactly as if picked in the dropdown, unless ☰
  **Auto-load source** is off (`autoLoad`). There is no
  built-in test card in the driver; with no source the Original panel shows NO SOURCE.
- ☰ **Auto-start emulators** (`autoStart`) starts both cores once per page load, when both default HEX files
  have arrived. Sound, Auto-load and Auto-start are `useStoredFlag` settings: local storage
  `analog-video-lab:{sound,auto-load,auto-start}`, on unless stored as `off`.
- Still images (`.png`, `.jpg`, ...) are sampled once into the raster and repeated every frame.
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
- Capture every `OUT PORTD` event and every relevant `PORTB`, Timer0, EEPROM and comparator read.
- Map firmware output `PORTD` bits PD3-PD5 to the 4051 select code.
- Preserve firmware timing in CPU cycles. Every line section is 320 Timer0 cycles; every PAL line is 640 cycles at 10 MHz.
- The 4051 output is the encoded mux signal:
  - `0x00`: normal video
  - `0x20`: inverted video
  - `0x10`: inverted burst
  - `0x08`: black
  - `0x28`: sync
- The 4051 encoded output is the source for the encoded scope and decoder X1 pin 20.

### 3. Decoder firmware boundary

- Feed the encoded mux/CVBS waveform to decoder X1 pin 20 simulation/comparator input.
- Execute the decoder Intel HEX independently with a separate CPU core and EEPROM image.
- Execute the decoder Intel HEX in AVR8js or a WASM-replaced CPU core, that is fast to work in real time or allow step-by-step simulation for debugging and analysis.
- Capture decoder `OUT PORTD` events and reconstructed mux outputs.
- The decoder 4051 output becomes the decoded waveform and decoded frame raster.
- Never derive the decoded frame directly from the source raster. It must use decoder output codes and a PAL raster reconstruction stage.

## 4051 and analog responsibilities

- Firmware controls `PD3-PD5` mux select; do not infer image transformations in React state.
- The analog model converts mux codes into PAL voltage levels.
- The model must distinguish sync tip, back porch, burst, black, normal video and inverted video.
- Color burst phase is modeled separately from luminance when the implementation adds chroma.
- Comparator threshold is configurable and emulator-only until calibrated against a real board/scope.

### PAL model values (`video-driver/pal.ts`)

- 625 lines, 25 frames / 50 fields per second, 64 µs lines; levels: sync tip 0 V, blanking = black 0.3 V, peak white 1.0 V, burst ±150 mV.
- Horizontal timing (µs): front porch 1.5, sync 4.7, breezeway 0.6, burst 2.5, back porch 1.6, active video 52.6, right blanking 0.5.
- Equalizing pulses 2.35 µs, broad pulses 27.3 µs; burst blanking per ITU-R BT.470; VBI lines 6–22; picture lines 23–310 and 336–622 interlaced into 576 rows.
- Sync slicer at 0.15 V (midway sync tip / blanking). Chroma is visual only (inverting stages invert the picture; an inverted burst flips a per-line hue error); the real 4.43 MHz subcarrier is not modelled.

## AT90S1200 emulation (`avr-emulator/avrRuntime.ts`)

- avr8js `CPU` per board, 512-word flash programmed over erased `0xFFFF`.
- EEPROM 64 bytes via `EEAR` / `EECR` / `EEDR`, 4-cycle read stall; all `0xFF` = standard mode; K0–K3 = shared key.
- Timer0 at CK with `TOV0` interrupt; a `TCNT0` write wins over the count of the writing instruction.
- Interrupt response 4 cycles (2 added to avr8js); one more instruction after `SEI` / `RETI`.
- 3-level hardware stack (4th push drops the oldest, counted); watchdog with 15 ms base timeout resets the core (counted).
- `ACSR.ACO` = composite above the slice level at the board's own time; `PORTD` / `PORTB` writes recorded with time.
- Each board has its own clock: crystal error ± 40 ppm VCXO pull selected by PB3, and a start phase offset (from `firmware/v41-encoder+decoder/sim/harness.py`), so the decoder must lock to the incoming sync. Both share one source time axis; the decoder input replays encoder `PORTD` writes up to its time (+1 cycle mux settling).
- Port-write history: four frames per core (the encoder may run up to two steps ahead of the decoder worker); snapshots pair the decoder's last frame with the encoder's frame ending at the same step, as typed-array mux timelines.
- Boards (`createBoard`) run in two workers: the encoder in `signalWorker.ts`, the decoder in the nested `decoderWorker.ts`, fed each step with the encoder's `PORTD` writes. `createFirmwareRuntime` runs both in one thread (headless checks). A paused board's snapshot is its latched `PORTD` code.

## Scope responsibilities

The scope is a page panel (header + body, left menu with a "Traces" group) and has one mode: the frame scope.
Single-line inspection is done by zooming the frame scope to one line (double-click a line); there is no separate line mode.

### Frame scope

- Show one continuous horizontal PAL frame waveform: 625 lines x 64 us, approximately 40 ms.
- Do not display a video image or a raster in the scope.
- Separate Original, Encoded and Decoded trace layers remain selectable (left menu checkboxes).
- Encode/decode trace points come from their firmware `PORTD` mux timelines; the original trace comes from source PAL raster luminance.
- Line zones (sync tip, burst, back porch, active video, ...) are shaded per line; line boundaries are marked.
- Mouse hover reports frame offset (ms), PAL line, position in the line (us), line type (`lineZoneName`), line zone (`LineZone`) and the voltage of each visible layer.
- Axis edge labels show the start and end of the visible view as line + position in line (e.g. `Line 250 · 0.00 us` ... `Line 250 · 64.00 us`).
- Horizontal zoom ranges from the whole frame to a single line; the mouse wheel zooms around the pointer, a two-finger pinch around the point between the fingers.
- Drag on the trace (left button or one finger) pans; double-click or double-tap zooms to the full line under the pointer. Canvas input uses pointer events (`touch-action: none`).
- A range bar under the trace has two draggable knobs (left / right edge of the view); dragging the window between them pans, pressing the track centres the window there; a "Full frame" button resets the view.
- Line numbering and field sync must remain stable across zoom/pan.


## Real-time firmware performance

- Maintain two persistent AVR cores: one encoder and one decoder, each in its own worker.
- Use `avrInstruction(cpu)` as the execution unit; `cpu.tick()` only when an interrupt is pending (no avr8js clock events are used). Clock scale and watchdog limit are cached and updated on `PORTB` / `WDTCR` writes.
- The comparator reads `videoDriver.sourceVoltageAtCycle` (allocation-free) on every `in ACSR`.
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

- Page toolbar: preset dropdown (loads on selection) on the left, **Load Url** (opens the link box `[Load][input][×]`: any URL or local path; Esc / × closes it), **Open** (local video file; files can be dropped anywhere on the toolbar; Cancel in the converting box), and **Start / Reset Emulators** (starts both cores; once started, resets both; pausing is per core in the Firmware Emulator panel) on the right. Top-bar status messages fade out after 5 s; on phones the status is a toast under the top bar.
- Sections are page panels that can be closed (reopen from the ☰ menu) and reordered by dragging their header: videos, Firmware Emulator, Scope. The ☰ menu also opens **Documentation** (`panels/DocumentationPanel.tsx`, lazy loaded, full-height overlay, one at a time with About: discovered at build time with `import.meta.glob` – every `hardware/*/*.md` and `firmware/*/*.md` (`?raw`), pictures under those folders and `docs/img` (`?url`), and the `board.json` / `firmware.json` manifests (JSON) – so new board or firmware folders appear with no code change; left menu grouped Hardware (boards running the most firmware first) / Firmware (by board, then most programs), README first then the folder's other Markdown files, plus the open file's h2 sections; a header above the text from the manifests: description, board -> its firmware, firmware -> its programs' boards, each program's input -> output (outputName), MCU, clock, video / audio driver; the text scrolls by hand, white on dark; `vite.config.ts` sets `server.fs.allow: ['..']`; links to these files or to a board / firmware folder switch the panel, other repository paths open on GitHub, pictures full size, unsafe schemes render as text; heading ids get the prefix `doc-`) and **About** (`panels/AboutPanel.tsx`, also opened by clicking the top-left logo; full-height overlay: dancing logo, faster on hover; credits scrolling in green, scrollable by wheel / drag / touch, hover pauses; Esc closes; no auto-scroll with reduced motion).
- The Firmware Emulator panel holds the per-core run controls and Reset in its header, and a ▼ / ▲ toggle for its configuration area (hidden by default) with a left menu: Running status (Runtime, CPU stats) and Configuration (Flash Load, EEPROM Load / Edit = encoder and decoder EEPROM editors side by side: compact hex dump, Intel HEX collapsed by default).
- Runtime shows the firmware frame rate, dropped UI frames, dropped CPU cycles and mux switches per frame, plus the UI refresh rate selector: 50, 25, 15, 10, 5, 1 fps.
- Static bitmap uses the same frame pipeline as video but repeats one frame.
- Video conversion remains browser-local with FFmpeg WASM.
- Encoded/decoded canvases are drawn by render workers from the latest firmware snapshot and do not block firmware execution.
- Scope canvas redraw is rate-limited and optional; waveform layers can be paused independently.
- CPU stats (registers, SREG, ports, EEPROM key) update at UI FPS, not CPU instruction frequency.

## Display responsibilities

- Original panel: source raster, static image or converted video frame, with a cross at the scope cursor point.
- Encoded panel: mux/PAL output generated from encoder firmware and source raster.
- Decoded panel: PAL raster reconstructed exclusively from decoder 4051/mux output.
- Output panels: TV (visible picture) / Raw (all 625 lines incl. sync, burst, VBI, interlaced) and Color / B&W toggles; ↗ expands a panel to the row (4:3, fitted to the window); ⛶ (or double-click on an output screen) puts the panel's `.screen` in browser full screen (`requestFullscreen`, button hidden without `document.fullscreenEnabled`).
- NO SIGNAL means encoder/decoder did not emit valid `PORTD` mux/video states; NO SOURCE means no source is loaded.
- TV view is a receiver model (`checkSync` in `pal.ts`): sync pulses are checked against PAL (a constant line phase is accepted). Non-standard V sync rolls the picture; lines without a standard H sync are shifted by a random walk; `drawFrame` returns the `ReceiverLock`. Without vertical lock the panel shows a 10 s countdown, then a semi-transparent NO SIGNAL overlay with **Ignore, show anyway**. Raw view is never moved.
- Format overlay reports the source (preset group and name, kind, host, raster size) for original; PAL 625/50i/720x576 for simulated outputs.

## Firmware status

- CPU stats show both cores side by side:
  - PC, opcode, cycle count
  - hardware stack depth / deepest / overflows (AT90S1200 3-level stack)
  - clock error (crystal + VCXO pull), watchdog resets
  - Timer0, TIFR and TIMSK
  - EEPROM key bytes K0–K3 held by the core
  - SREG flags, 32 general registers
  - PORTB and PORTD values with pin meanings
  - port write count and VALID / NO VALID VIDEO state
- Runtime shows firmware frame rate, UI refresh rate selector, dropped UI frames, dropped CPU cycles and mux switches per frame.
- PORTB descriptions map actual pins: data window, VCXO dither/clamp/enable, SCART and stability.
- PORTD/PD3-PD5 meanings map to 4051 select code.
- Status values are snapshots, never per-instruction unless a debug mode is explicitly enabled.
- EEPROM editors (compact hex dump by address, firmware-agnostic: no key legend or key marking; or the Intel HEX text, collapsed by default) can be applied to the running AVR; a new flash HEX reprograms and resets that core (its EEPROM is kept).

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
  `description`, `video` {input, output}, `audio` {input, output} (only boards that switch audio: CV11, V5,
  V6), `pins` [{pin, port, signal (camelCase), dir in|out|clock,
  description}] for every wired MCU pin, `mux` {part, select [signals for A, B, C], inputs [{channel, code,
  signal, description}]}. Boards are standalone (no inheritance) and carry no MCU model or clock. Mux signal
  names follow the video driver's `MUX` keys (video, black, invertedBurst, invertedVideo, sync); a level the
  driver does not model gets its own camelCase name (V5 / V6 X3 `levelDac`); `code` is the
  port value that selects the channel through the board's select wiring.
- Boards today: `v41` (original), `v5` and `v6` (V41-compatible: same port -> signal names, 4051 select wired
  in reverse order but same mux codes, plus audio PB5 / PD0, LM393 inputs PD1 / PD2 and a 2-bit resistor DAC from PB5 / PB7 on 4051 X3), `cv11`
  (different design: no VCXO, 4051 on PD2-PD4, clamp switches on PD6, audio on PB2-PB4). V5 / V6 / CV11 were
  read from schematic pictures; on all three the white level (Q12 / Q13 peak detector on C3) only clamps the
  inverted video, it is not a 4051 input. V5, V6
  and CV11 were made for Cabovisão, a Portuguese cable operator that scrambled the audio as well as the video
  (hence their audio pins); the lab models video only (no audio driver code yet).
- Audio scrambling = spectral (frequency) inversion around the line frequency, 15.625 kHz (`audioDriver`
  `spectralInversion`): the audio is switched between a normal and an inverted (LM358) copy every half line
  (32 µs), i.e. multiplied by ±1 at the line rate, then low-pass filtered; the same switching descrambles.
  - CV11 (`CV11f.hex`, read from a disassembly, not run): `r29` = PORTB image, reset value `0x14` (VOL PB4 +
    SOMI PB2); coded mode = `r19` bit 4 (also clears VOL and SOMI); the Timer0 ISR (every 320 cycles, reload
    `0xC3` nominal) closes SOMI (PB2) or SOMN (PB3) on alternate half lines (`r19` bit 0, flipped by the main
    loop) for a short pulse ended at a fixed TCNT0 (`0xCD`–`0xD1`): 31.25 kHz sampling with alternating sign.
    PD6 drives the clamp switches (IC1D, Q9 to black; Q14 inverted video to white), not a data window.
  - V5 / V6 (schematic): IC6A inverts SOM_CODIF (SCART audio in); 4053 X (A = SOM_INV PB5) picks normal /
    inverted -> RC low-pass -> IC6B -> SOM_OUT; 4053 Y / Z (B, C = SOM_DIR PD0) send the direct audio or
    SOM_OUT to the SCART outputs. R45 pulls SOM_DIR down on the V5 (marked *Retirar*) and up on the V6. No V5 /
    V6 firmware is kept; a firmware toggling PB5 every half line would use the same method.
  - V41 encoder / decoder / overlay on a V5 / V6: `DDRB = FC` with PB5 never set (audio never inverted),
    `DDRD = 38` (PD0 input), so R45 decides: original audio on the V5, filtered normal audio on the V6;
    scrambled audio is not descrambled. Their `audioDriver` is `none`.
- Reading the boards and HEX-only firmware: the EAGLE 4 `.sch` / `.brd` files are binary, so read the
  schematic pictures; zoom by cropping with ffmpeg (no PIL here), e.g.
  `ffmpeg -i in.png -vf "crop=w:h:x:y,scale=2*w:2*h:flags=neighbor" /tmp/out.png`, then view the crop.
  There is no avr-objdump (only avra): disassemble an AT90S1200 HEX with a small ad-hoc Python decoder
  (ldi / out / in / sbi / cbi / sbrc / sbrs / rjmp / rcall / br* / ALU ops) kept in `/tmp`, never committed.
  Note in the README what was read from pictures or a disassembly rather than run or measured.
- `firmware/`: `README.md` (index: folder, board, one line), `firmware.schema.json`, and one folder per firmware
  named `<board>-<name>` for board-specific firmware (`v41-encoder+decoder`, `cv11-encoder+decoder`;
  `overlay` predates the rule). Every firmware folder has a `README.md` (the only document for it: how it
  works, build, tools, tests, status, and a Manifest section with everything in `firmware.json`: per program
  board, MCU / clock, video / audio driver, input -> output, files, mapped ports) and a `firmware.json`: `name`, `description`,
  `firmware` (one AVR emulator each) [{id, name, board (one board id), input, output
  (each a screen `source` / `tv1` / `tv2` – the Original picture and the two output screens, today Encoded and
  Decoded – or another entry's id; ids may not be source / tv1 / tv2), outputName (the title of the TV screen it
  targets, e.g. Encoded / Decoded / Overlay), mcu (== the source's `.device`), clockHz, videoDriver (`web/src/video-driver/<videoDriver>.ts`), audioDriver
  (`spectralInversion` / `none`), pins {port: board signal} (only
  the ports the program uses), asm (optional: omitted for HEX-only firmware), hex, eeprom (HEX or null =
  erased)}]. Sources, `tools/`, `sim/`, `tests/` live inside the folder; a folder with sources has
  `tools/build.py` (reads `firmware.json`, assembles with avra, writes the flash HEX and a full EEPROM image,
  LF line ends, by-products in a temp folder).
- Moving or renaming: `git mv`, then update every path (READMEs, skill, `.gitignore`, tool docstrings, comments
  that name the folder). The Documentation panel, the Docker build and the Pages trigger use wildcards
  (`hardware/*`, `firmware/*`), so new or renamed folders need no change there.
  The firmware sources are UTF-8 (`encoder.tpl` -> `encoder.asm` via `gen_encoder.py`, `decoder.asm`); keep them
  UTF-8 with their line ends (the Python sim still reads legacy Windows-1252 sources as a fallback).
- Validate after changes: both schemas (jsonschema; system pip is externally managed, so use a venv, e.g.
  `python3 -m venv /tmp/jsv && /tmp/jsv/bin/pip install jsonschema`), board ids == folder names, unique pins / signals / ports
  per board, every mux `code` == the channel bits through the select ports, every firmware `pins` entry
  matches its board, every `input` / `output` is source / tv1 / tv2 or another entry's id, `mcu` == `.device`,
  referenced files exist, `tools/build.py` reproduces the HEX files
  byte for byte, and every relative Markdown link and anchor resolves (GitHub slugs keep `_`, e.g.
  `#why-encodertpl-and-gen_encoderpy`).
- Planned, not implemented (do not build it unasked): the lab will read these manifests. Selecting a firmware
  selects its programs' `board`; selecting a board overrides the firmware's board, which works when every port the
  firmware maps carries the same signal on that board (e.g. V41 firmware on V5 / V6, not on CV11). Today the
  lab still loads `web/public/firmware/*.hex` (copies of the V41 encoder / decoder HEX). Also planned: an audio
  driver for `spectralInversion` (the board `audio` connections and the firmware's audio pins drive it), and
  modelling the V5 / V6 X3 `levelDac` levels.

## Deployment

- `web/Dockerfile`: build context = repository root (copies `web/`, `docs/`, `hardware/`, `firmware/` minus `firmware/*/{sim,tests,tools}`; root `.dockerignore`); Node 22 build stage (`npm ci`, `npm run build`) and runtime running `server.ts` with `tsx` (Express: `dist/`, SPA fallback, `/healthz`, `PORT` default 8080).
- `deployment/`: `docker-build.sh`, `docker-run.sh`, `docker-compose.yml` (image and container `analog-video-lab`, context `..`, dockerfile `web/Dockerfile`), `docker-push.sh` (buildx, default `PLATFORMS=linux/amd64`, pushes to `ghcr.io/chaveiro/analog-video-lab`, `GITHUB_TOKEN` login, `TAG` / `ALSO_LATEST` / `PLATFORMS` overrides, OCI source label).
- GitHub Pages: `.github/workflows/pages.yml` builds `web/` and publishes `dist/` to <https://chaveiro.github.io/Analog-Video-Lab/> (runs on pushes touching `web/`, `docs/`, `hardware/`, `firmware/`); Vite `base: './'` and relative asset paths make one build work at a root and under a subpath.
- Run anywhere: `docker run -d --name analog-video-lab -p 8080:8080 --restart unless-stopped ghcr.io/chaveiro/analog-video-lab:latest`; local build: `docker compose -f deployment/docker-compose.yml up -d --build`.
- Custom presets in a container: mount `sources.json` at `/app/dist/config/sources.json`.

## Completion rule

Do not mark the signal laboratory complete until a real source frame has traveled through encoder firmware to encoded mux/CVBS, then through decoder firmware to a decoder output raster, and all three scope/vision displays and firmware status come from the same synchronized frame state.
