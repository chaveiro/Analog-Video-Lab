---
name: analog-video-lab
description: "Use when recreating or extending the Analog Video Lab (web/): a browser PAL signal laboratory that runs the AT90S1200 encoder/decoder firmware in real time. Covers AVR firmware execution in workers, PAL frame generation through a replaceable video driver, 4051 mux routing, encoded/decoded CVBS paths, X1 pin 20 input, the frame scope, sources (test cards, images, files, HLS, M3U playlists via sources.json), the Firmware Emulator panel (CPU stats, HEX, EEPROM), performance throttling and Docker deployment."
---

# Analog Video Lab + Encoder/Decoder

## Authority and provenance

- Treat `firmware/decoder.asm` as the historical firmware source.
- Treat `firmware/encoder.asm` and its Intel HEX as the generated encoder.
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
| `videoDriver.ts` | Driver contract (`VideoStandardDriver`) and standard-independent helpers: 4051 mux chain, mux timelines, line ranges. |
| `pal.ts`, `videoStandard.ts` | PAL driver (timing, levels, zones, raster, `drawFrame`) and the selected driver. Replace here for e.g. NTSC. |
| `avrRuntime.ts`, `ihex.ts` | Two AT90S1200 cores (avr8js), EEPROM, PORTD event capture, snapshots; Intel HEX parsing. |
| `signalWorker.ts` | Firmware worker: steps both cores in real time, posts snapshots (with ack back-pressure) and feeds the render workers. |
| `renderWorker.ts` | One per output panel: draws encoded / decoded frames on an OffscreenCanvas. |
| `videoSource.ts`, `sourceRaster.ts`, `media.ts` | Source handling: hls.js / native playback, `sources.json` + M3U playlists, still images, FFmpeg WASM conversion. |
| `App.tsx` | Shared state, source sampling, worker wiring, toolbar, ☰ menu, drag-to-reorder sections. |
| `panels/` | `VideoPanel`, `ScopePanel`, `FirmwareEmulatorPanel` (+ `FirmwareConfig`, `FirmwareStatus` content), `panelChrome`. |
| `SourcePresetSelect.tsx` | Memoized preset dropdown (about a thousand entries). |
| `scripts/make-test-cards.mjs` | Generates the test cards (`npm run test-cards`). |

## Sources

- Presets come from `web/public/config/sources.json` (served from `public/`, editable without a rebuild):
  `sources` (videos, HLS streams, still images; urls absolute or site-relative) and `playlists` (M3U / M3U8
  channel lists, fetched and read as they are, grouped by `group-title`).
- The **first `sources` entry is the default picture**, loaded exactly as if picked in the dropdown. There is no
  built-in test card in the driver; with no source the Original panel shows NO SOURCE.
- Still images (`.png`, `.jpg`, ...) are sampled once into the raster and repeated every frame.
- A link or file is played once, by the Original panel's `<video>`; that element is also sampled for the firmware.
- HLS uses hls.js (audio streams hidden in the TS segments, so codec gaps do not stop video); native HLS only without MSE.
- Local files are converted in the browser with FFmpeg WASM to the raster size and frame rate; typed local paths open the file picker.
- Remote media must allow CORS or its pixels cannot be sampled; browsers cannot send playlist `#EXTVLCOPT` headers (origin, referrer, user-agent) or ClearKey DRM.
- Test cards (`public/media/test-cards/`): PAL card, EBU 100/0/75/0 bars, Philips circle (PM5544 style), 16:9 widescreen circle (anamorphic and letterbox), FuBK style, grey scale + multiburst + PLUGE, crosshatch. Gratings use real frequencies for 720 pixels over the 52.6 µs active line; circles are round for the display aspect.

## PAL raster responsibilities

### 1. Source PAL raster

- Static bitmap is a repeated identical 720x576 frame source at 25 frame updates per second.
- Video frames are sampled at 625 PAL lines, 50 interlaced fields, 64 us per line.
- Generate 625-line field sync, equalizing pulses, vertical blanking and active video ond other required pal signals.
- support replace the PAL component with a different implementation if needed like NTSC, but not implement it directly in this skill
- Map source luminance into active PAL video windows.
- Preserve separate line and field identity: field 1 uses lines 1-312 and field 2 uses 313-625.
- X1 pin 20 receives the composite source/CVBS level. The visual original panel shows the source raster, not scope data.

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
- Horizontal zoom ranges from the whole frame to a single line; the mouse wheel zooms around the pointer.
- Left-button drag on the trace pans; double-click zooms to the full line under the pointer.
- A range bar under the trace has two draggable knobs (left / right edge of the view); dragging the window between them pans, pressing the track centres the window there; a "Full frame" button resets the view.
- Line numbering and field sync must remain stable across zoom/pan.


## Real-time firmware performance

- Maintain two persistent AVR cores: one encoder and one decoder.
- Use `avrInstruction(cpu)` plus `cpu.tick()` as the execution unit.
- Step cores in bounded batches, not a full 625-line run inside one React render.
- Target the PAL cadence: 625 lines x 640 cycles x 10 MHz = 40 ms line/frame time.
- Decouple CPU simulation from UI rendering.
- Use `requestAnimationFrame` for presentation, with a separate firmware accumulator.
- Production defaults:
  - 50 source updates/sec for interlaced PAL fields or 25 frame updates/sec.
  - 25-50 Hz event/canvas UI refresh when accuracy permits.
  - Optional 1, 5, 10, 15 or 25 fps "UI-only" FPS mode.
- UI FPS throttling changes rendering cadence, not CPU frame state.
- Firmware cores should continue to execute in real time independently of image rendering.
- If CPU batches fall behind, report a dropped-cycle or dropped-frame counter instead of hiding lag; skip the excess (never carry a growing backlog that keeps the worker saturated).
- Web workers are preferred for AVR stepping and PAL event generation.
- Main thread should receive snapshots and canvas-ready buffers only.
- The UI acknowledges each snapshot after drawing it; the worker never queues snapshots faster than the UI draws.

## UI responsiveness

- Page toolbar: Load video, link box (any URL, local path or dropped file), preset dropdown (loads on selection), and **Start / Pause Emulators** (both cores) on the right.
- Sections are page panels that can be closed (reopen from the ☰ menu) and reordered by dragging their header: videos, Firmware Emulator, Scope.
- The Firmware Emulator panel holds the per-core run controls and Reset in its header, and a ⚙ button for its configuration area (hidden by default) with a left menu: Running status (Runtime, CPU stats) and Configuration (Firmware HEX, Encoder EEPROM, Decoder EEPROM).
- Runtime shows the firmware frame rate, dropped UI frames, dropped CPU cycles and mux switches per frame, plus the UI refresh rate selector: 50, 25, 15, 10, 5, 1 fps.
- Static bitmap uses the same frame pipeline as video but repeats one frame.
- Video conversion remains browser-local with FFmpeg WASM.
- Encoded/decoded canvases are drawn by render workers from the latest firmware snapshot and do not block firmware execution.
- Scope canvas redraw is rate-limited and optional; waveform layers can be paused independently.
- CPU stats (registers, SREG, ports, EEPROM key) update at UI FPS, not CPU instruction frequency.

## Display responsibilities

- Original panel: source raster, static image or converted video frame.
- Encoded panel: mux/PAL output generated from encoder firmware and source raster.
- Decoded panel: PAL raster reconstructed exclusively from decoder 4051/mux output.
- NO SIGNAL means encoder/decoder did not emit valid `PORTD` mux/video states; NO SOURCE means no source is loaded.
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
- EEPROM editors (bytes or Intel HEX) mark K0–K3 and can be applied to the running AVR; a new flash HEX reprograms and resets that core (its EEPROM is kept).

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

## Completion rule

Do not mark the signal laboratory complete until a real source frame has traveled through encoder firmware to encoded mux/CVBS, then through decoder firmware to a decoder output raster, and all three scope/vision displays and firmware status come from the same synchronized frame state.
