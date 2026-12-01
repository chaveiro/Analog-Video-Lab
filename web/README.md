# Analog Video Lab (web)

Browser laboratory of the **Analog Video Lab + Encoder/Decoder** project. It runs the real encoder and decoder
firmware (Intel HEX) on two emulated AT90S1200 cores in real time, feeds them a software PAL signal built from a
picture or video, and shows the original, encoded and decoded pictures, a full-frame scope and the CPU state.

![Analog Video Lab](../docs/img/analog-video-lab.png)

> **Emulator only.** The CPU cores are cycle-accurate for the instructions the firmware uses, but the PAL signal
> and the 4051 / analog board are a software model. Nothing here is a hardware measurement.

**Contents:** [Quick start](#quick-start) · [Features](#features) · [Simulator workflow](#simulator-workflow) ·
[Architecture](#architecture) · [Firmware emulation](#firmware-emulation) · [Signal model](#signal-model-pal-driver) ·
[Sources](#sources-and-configuration) · [Code map](#code-map) · [Development](#development) · [Deployment](#deployment) ·
[Limitations](#limitations)

## Quick start

Requires Node.js 22 or newer.

```sh
cd web
npm install
npm run dev           # dev server with hot reload: http://localhost:5173
npm run build         # type-check (tsc -b) + production build into dist/
npm run preview       # serve dist/ locally
npm run lint          # oxlint
npm run test-cards    # regenerate public/media/test-cards/*.png
```

Docker: see [deployment/README.md](../deployment/README.md) (`http://localhost:8080`).

## Features

### Toolbar

Left to right (on phones the presets and the open link box take their own rows). A video file can be dropped
anywhere on the toolbar. Status messages appear in the top bar and fade out after 5 s.

| Control | What it does |
|---|---|
| **Preset dropdown** | Entries of `public/config/sources.json` and its M3U playlists, grouped; picking one loads it at once. |
| **Load Url** | Opens the link box: any http(s) video, `.m3u8` (HLS) or image link, played as is (**Load**, or Enter; **×** or Esc closes it). A typed local path (`K:\…\clip.mov`, `/home/…`) opens the file picker, since pages cannot read local paths. |
| **Open** | Pick a local video file; it is converted in the browser (FFmpeg WASM) to 720×576, 25 fps, PAL pixel aspect, and played. While converting, the progress box shows **Cancel**. |
| **Start / Reset Emulators** | Starts both firmware cores; once started, resets both (firmware and EEPROM reload on the next start). Pause each core from the Firmware Emulator panel. |

### Video panels

- **Original:** the source as loaded (still image or `<video>`), with a cross showing the point under the scope cursor.
- **Encoded / Decoded:** pictures rebuilt only from the firmware's 4051 mux output (`PORTD`). They show NO SIGNAL
  until the firmware drives valid mux codes. In **TV** view, when the receiver has no vertical lock (field sync not
  standard, e.g. the encoded signal), the picture rolls under a 10 s countdown and then a semi-transparent NO SIGNAL
  covers it (the picture keeps rendering underneath); **Ignore, show anyway** hides it until the lock returns and is
  lost again. It disappears as soon as the lock returns.
- Per panel: **TV / Raw** (visible picture, or all 625 lines including sync, burst and VBI, interlaced) and
  **Color / B&W**; **↗** expands a panel to the full row (4:3, fitted to the window); **⛶** (or a
  double-click on an output screen) shows it full screen, Esc leaves.
- **TV** behaves like a receiver: it checks the panel's sync pulses against PAL (4.7 µs line sync, 2.35 µs
  equalizing and 27.3 µs broad pulses at their half-line positions; a constant line-phase offset is accepted).
  Non-standard V sync (e.g. the encoded signal, which has no equalizing/broad pulses) makes the picture roll at a
  random, wandering speed; lines without a standard H sync are shifted left/right by a random walk. **Raw** is
  never moved.
- The label under each picture gives the source (preset, kind, host, raster) or the output format (PAL 625 / 50i · 720×576).

### Firmware Emulator panel

- Header: **▶ / ⏸ Encoder**, **▶ / ⏸ Decoder** (run / pause each core, state kept; a paused core keeps driving its
  last 4051 code, so its panel and scope show that latched code over the whole frame), **↺ Reset** (drop both cores),
  **▼ / ▲** (show / hide the configuration area, hidden by default), **×** (close; reopen from ☰).
- **Running status → Runtime:** firmware frame rate, **UI refresh rate** selector (50, 25, 15, 10, 5, 1 fps),
  dropped UI frames, dropped CPU cycles, 4051 mux switches per frame (encoder / decoder).
- **Running status → CPU stats** (both cores side by side): VALID / NO VALID VIDEO, port writes, PC, opcode,
  cycles, hardware stack depth / deepest / overflows, clock error (ppm), watchdog resets, TIMER0, TIFR / TIMSK,
  EEPROM key K0–K3, SREG flags, PORTB and PORTD bits with pin meanings (PORTD → 4051 input), 32 registers.
- **Configuration → Flash Load:** use the default encoder / decoder HEX or upload one. A new HEX for a running
  core reprograms its flash and resets it (EEPROM is kept).
- **Configuration → EEPROM Load / Edit:** the encoder and decoder EEPROM side by side (stacked on narrow screens),
  each a compact hex dump of the 64 bytes (row address + 8 bytes), the same for any firmware. Edit bytes or
  the Intel HEX text (collapsed by default; **Apply HEX**), upload / save `.eep.hex`, and
  **Apply to running AVR**. A dot on the menu item marks edits that are not yet in a running core.

### Scope panel

- One continuous trace of the whole frame (625 lines × 64 µs ≈ 40 ms) for **Original**, **Encoded** and
  **Decoded** (checkboxes in the left menu), with line zones shaded (front porch, sync tip, breezeway, burst,
  back porch, active video, right blanking) and line boundaries marked.
- Zoom from the full frame to a single line: mouse wheel (around the pointer), **double-click** a line (zoom to
  that line), drag to pan, or the **range bar** (two knobs for the left and right edge, drag the window between
  them, click the track to centre it, **Full frame** to reset).
- Touch: **pinch** to zoom (around the point between the fingers), one-finger drag to pan (the readout follows the
  finger and stays where it lifts), **double-tap** to zoom to a line; the range bar has bigger knobs on touch screens.
- Axis: start and end of the view (`Line 250 · 0.00 µs` … `Line 250 · 64.00 µs`); the centre readout gives frame
  time (ms), line, position in the line (µs), line type (e.g. *Visible Image*, *Field Vertical Synch pulses*), line
  zone and the voltage of each trace with its level name (sync, blanking, black, peak white).

### Layout

- ☰ menu: show / hide the Firmware Emulator, the Scope, the **Documentation** and **About**;
  **Sound** turns the source's sound on or off. The player's own mute button changes it too, and this
  browser remembers it across reloads (local storage `analog-video-lab:sound`, on by default).
  **Auto-load source** shows the first preset link when the page opens, and **Auto-start emulators** starts
  the encoder and decoder once their firmware is loaded. Both are on by default and remembered the same way
  (`analog-video-lab:auto-load`, `analog-video-lab:auto-start`).
- **Documentation** is a full-height panel over the page that shows the boards and the firmware: every
  Markdown file in a `hardware/<board>/` or `firmware/<firmware>/` folder (README first, then e.g.
  [PROTOCOL.md](../firmware/v41-encoder+decoder/PROTOCOL.md)), found at build time, so a new board or firmware
  folder appears without code changes. The menu on the left groups them under Hardware and Firmware (boards that
  run the most firmware first, firmware in the order of its board) and lists the sections of the open file;
  above the text a header from the folder's `board.json` / `firmware.json` gives the description and links
  the board to its firmware (and the firmware to its board and emulators: input → output screen,
  MCU, clock, video and audio driver). Links between these files or to their folders open in the panel; other repository files open
  on GitHub and pictures full size, in a new tab. × or Esc closes it. The files are bundled at build time
  (`import.meta.glob`), so editing them and rebuilding updates the panel.
- **About** is a full-height panel over the page: the
  logo's PAL line dancing, faster on hover, and the project credits scrolling in green; hover pauses the scroll, the
  wheel, a drag or touch scroll it, links open in a new tab, × or Esc closes it. The top-left logo dances on hover
  and opens About when clicked.
- Drag a panel header to move the video row, Firmware Emulator or Scope above or below each other.

## Simulator workflow

The signal travels through the same chain as on the real boards. Nothing downstream of the source is drawn
from the source picture directly: encoded and decoded signals exist only as the 4051 output selected by the
firmware.

**X1 pin 20** is each board's video input: pin 20 (composite video in) of the input SCART connector X1 (see
[hardware/v41/README.md](../hardware/v41/README.md)). The encoder receives the source there, the decoder the encoder's
output. It is not the 4051 input X1 (`pr`, black level) in the mux table below.

```mermaid
flowchart TD
  SRC["Source<br/>test card · image · file · link · HLS"] --> RASTER["720×576 RGBA raster<br/>(sampled at ≤ 25 fps)"]
  RASTER --> CLEAN["Clean PAL composite<br/>pal.ts cleanSignalAt(line, u)"]
  CLEAN -->|"X1 pin 20 · sync slicer → ACO"| ENC["Encoder AT90S1200<br/>encoder.hex + EEPROM"]
  ENC -->|"OUT PORTD (PD3–PD5)"| ENCMUX["Encoder 4051<br/>vn · pr · bi · vi · sy"]
  CLEAN --> ENCMUX
  ENCMUX -->|"encoded CVBS"| ENCOUT["Encoded picture + trace"]
  ENCMUX -->|"X1 pin 20 · sync slicer → ACO"| DEC["Decoder AT90S1200<br/>decoder.hex + EEPROM"]
  DEC -->|"OUT PORTD (PD3–PD5)"| DECMUX["Decoder 4051"]
  ENCMUX --> DECMUX
  DECMUX -->|"decoded CVBS"| DECOUT["Decoded picture + trace"]
```

Step by step:

1. **Source → raster.** A still image is drawn once into a 720×576 canvas; a video is sampled from the Original
   panel's `<video>` with `requestAnimationFrame`, at most at the PAL frame rate (25 fps) and the UI refresh rate.
   The RGBA pixels go to the firmware worker, the render workers and the scope.
2. **Raster → clean composite.** The PAL driver turns any `(line, u)` point (line 1–625, `u` = 0..1 of the 64 µs
   line) into a voltage: sync and equalizing / broad pulses, burst, blanking, black and Rec. 601 luminance of the
   raster pixel shown at that point (fields interlaced: lines 23–310 → even rows, 336–622 → odd rows).
3. **Encoder input.** When the encoder firmware reads `ACSR`, the comparator output `ACO` is the clean composite at
   the encoder's own clock time compared with the sync slice level (midway between sync tip and blanking).
4. **Encoder output.** Every `OUT PORTD` is recorded with its time; bits PD3–PD5 select the 4051 input. The
   encoded signal at any point is the 4051 output for the code held at that time.
5. **Decoder input.** The decoder's comparator sees the **encoder 4051 output**: the encoder writes are replayed
   up to the decoder's clock time (plus one cycle of mux settling), and the clean composite is passed through that
   code before slicing.
6. **Decoder output.** The decoder's `PORTD` writes select its own 4051, whose inputs carry the encoded signal: the
   decoded signal is the clean composite through both mux stages (encoder, then decoder).
7. **Display.** Snapshots carry the last frame of mux writes of each core as typed arrays. Render workers draw the
   encoded / decoded frames from them; the scope evaluates the same functions for its traces and readouts, so a
   readout always equals the plotted trace.

## Architecture

### Threads and messages

```mermaid
flowchart LR
  subgraph Main["Main thread (React)"]
    APP["App.tsx<br/>state · source sampling · toolbar"]
    VID["VideoPanel · ScopePanel<br/>FirmwareEmulatorPanel"]
    PLAYER["video element + hls.js"]
  end
  subgraph SW["signalWorker.ts"]
    RT["avrRuntime.ts<br/>encoder board"]
  end
  subgraph DW["decoderWorker.ts"]
    RTD["avrRuntime.ts<br/>decoder board"]
  end
  subgraph R1["renderWorker.ts (encoded)"]
    C1["OffscreenCanvas"]
  end
  subgraph R2["renderWorker.ts (decoded)"]
    C2["OffscreenCanvas"]
  end
  FF["FFmpeg WASM worker"]

  PLAYER -->|"frames"| APP
  APP -->|"configure · start · stop · reset · source · fps · eeprom · firmware · ack"| SW
  SW -->|"snapshot (typed arrays transferred)"| APP
  SW -->|"step (encoder PORTD writes) · snapshot · source · eeprom · firmware"| DW
  DW -->|"stepped · decoder snapshot"| SW
  SW -->|"ports (MessageChannel)"| R1
  SW -->|"ports (MessageChannel)"| R2
  APP -->|"canvas · source · view"| R1
  APP -->|"canvas · source · view"| R2
  APP -->|"file"| FF
  FF -->|"MP4 blob"| APP
```

- **Main thread:** React UI, source loading and sampling, the scope (drawn on a normal canvas). It never runs the
  CPU cores or the per-pixel frame model.
- **signalWorker.ts:** the firmware worker. Runs the encoder board in real time, drives the decoder worker and
  publishes snapshots.
- **decoderWorker.ts:** started by the firmware worker; runs the decoder board one step behind the encoder, in
  parallel with it. Each step brings the encoder's PORTD writes of that span (the decoder's X1 pin 20 input).
- **renderWorker.ts (one per output panel):** draws the encoded or decoded frame with `videoDriver.drawFrame` on an
  OffscreenCanvas transferred from the panel. Mux timelines reach it directly from the firmware worker over a
  `MessageChannel`, bypassing the UI thread; draws are coalesced so a late draw renders the newest frame, never a backlog.
- **FFmpeg worker:** `@ffmpeg/ffmpeg` with the core in `public/ffmpeg/` (loaded through blob URLs); conversions are queued.

### One frame through the system

```mermaid
sequenceDiagram
  participant UI as Main thread
  participant SW as signalWorker (encoder)
  participant DW as decoderWorker
  participant RW as renderWorkers
  loop every 16 ms
    SW->>SW: encoder runs up to source time
    SW->>DW: step (until, encoder PORTD writes)
    DW->>DW: decoder runs up to the same source time
    DW-->>SW: stepped
  end
  SW->>DW: snapshot request
  DW-->>SW: decoder snapshot (at its last step)
  SW->>SW: pair with the encoder state at that step
  SW->>RW: ports (mux timelines, copy)
  SW->>UI: snapshot (timelines transferred, CPU status, metrics)
  RW->>RW: drawFrame (encoded / decoded)
  UI->>UI: React render (status, scope)
  UI-->>SW: ack (after two animation frames)
  Note over SW,UI: next snapshot only after ack and the UI refresh interval
```

### Worker protocol

| Message (UI → signalWorker) | Payload | Effect |
|---|---|---|
| `configure` | encoder / decoder HEX and EEPROM | Stored; used when the cores are created. |
| `start` / `stop` | optional `core` | Start or pause one core or both; `start` creates the runtime on first use. |
| `reset` | – | Drop both cores, counters and the loop. |
| `source` | RGBA `ArrayBuffer` (transferred) | New source raster. |
| `fps` | UI refresh rate | Snapshot rate. |
| `ack` | – | The last snapshot has been drawn; another may be sent. |
| `renderer` | panel name, `MessagePort` | Connect a render worker; a snapshot is forced so it draws at once. |
| `eeprom` | core, 64 bytes | Write into the running core's EEPROM (seen on its next EEPROM read). |
| `firmware` | core, Intel HEX | Reprogram flash and reset that core (EEPROM kept). |

The worker answers with `snapshot` messages (`AvrRun`: last-frame mux timelines of both cores, CPU status, port
write counts, valid-video flags, firmware fps, dropped cycles) plus `droppedFrames` and the run state.

| Message (UI → renderWorker) | Payload |
|---|---|
| `canvas` | `OffscreenCanvas` (transferred once) |
| `channel` | `MessagePort` that receives `{ type: 'ports', ports }` from the firmware worker |
| `source` | RGBA `ArrayBuffer` |
| `view` | layer (`encoded` / `decoded`), display mode (`tv` / `raw`), colour mode (`color` / `bw`) |

| Message (signalWorker → decoderWorker) | Payload | Effect |
|---|---|---|
| `start` | decoder HEX, EEPROM, source pixels | Create the decoder board. |
| `step` | `until`, `length`, `run`, encoder PORTD writes (typed arrays, transferred) | Feed the writes to X1 pin 20, run to `until` if `run`; answers `stepped`. |
| `snapshot` | `frozen` (decoder paused) | Answers with the decoder's last-frame timeline (or, when frozen, its latched PORTD code) and status, and the `until` of its last step. |
| `source` / `eeprom` / `firmware` | as from the UI | Forwarded for the decoder board. |

### Real-time loop and back-pressure

- The CPU clock is 10 MHz: one 64 µs line is 640 cycles, a frame is 400 000 cycles (40 ms).
- Every 16 ms the worker adds the elapsed time (capped at 100 ms) × 10 000 cycles/ms to an accumulator and steps
  both cores by up to **one frame** per tick. If it falls further behind, the excess is counted as **dropped CPU
  cycles** and skipped (never carried over), so a slow machine runs slower than real time instead of freezing.
- The encoder and decoder run in parallel (two workers). The encoder may be at most **two steps** ahead of the
  decoder worker; beyond that it waits, so the pair runs at the speed of the slower core.
- A tick later than 34 ms counts as a **dropped UI frame**. The firmware frame rate shows the achieved speed.
- Snapshots are sent at the UI refresh rate and only after the UI acknowledged the previous one. Typed arrays
  are transferred to the UI and copied to the render ports; there are no per-event objects in messages.

## Firmware emulation

`avr-emulator/avrRuntime.ts` runs each board on an [avr8js](https://github.com/wokwi/avr8js) `CPU` with AT90S1200 behaviour added:

| Feature | Model |
|---|---|
| Flash | 512 words; a HEX is programmed over erased flash (`0xFFFF`). |
| EEPROM | 64 bytes via `EEAR` / `EECR` / `EEDR`; a read stalls the CPU 4 cycles. All `0xFF` = standard mode. |
| Timer0 | Counts at CK when `TCCR0` = 1; overflow sets `TOV0` and raises the Timer0 interrupt (`TIMSK`). A `TCNT0` write wins over the count of the writing instruction. |
| Interrupts | 4-cycle response (avr8js charges 2, 2 added); one more instruction runs after `SEI` / `RETI`. |
| Hardware stack | 3 return addresses; a 4th `RCALL` / interrupt drops the oldest (counted as overflow). |
| Watchdog | `WDTCR` enable + prescaler, 15 ms base timeout; a timeout resets the core (counted). |
| Comparator | `ACSR.ACO` = composite above the sync slice level at the board's time. |
| Ports | Every `PORTD` / `PORTB` write is recorded with its time; PD3–PD5 drive the 4051. |
| Clock | Each board keeps its own time: crystal error plus a ±40 ppm VCXO pull selected by PB3, and a start phase offset (from `firmware/v41-encoder+decoder/sim/harness.py`), so the decoder really has to lock to the incoming sync. |

Both boards share one source time axis (the cable). Each step advances source time by exactly the requested
cycles and runs each running core until its own clock reaches it. `avrRuntime.ts` exposes each core as a `Board`
(the encoder hands over its PORTD writes, the decoder takes them as its X1 pin 20 video input), so the boards run in two
workers in the app and in one thread with `createFirmwareRuntime` (headless runs). Port-write history is kept
for four frames; a snapshot pairs the decoder's last frame with the encoder's frame ending at the same step.

The default firmware is `public/firmware/encoder.hex` and `decoder.hex`, assembled from `firmware/v41-encoder+decoder/*.asm`
(see [firmware/v41-encoder+decoder/README.md](../firmware/v41-encoder+decoder/README.md)). Each firmware folder also
describes itself in a `firmware.json` and each board in `hardware/<board>/board.json`
([firmware index](../firmware/README.md), [hardware index](../hardware/README.md)); the lab does not read them yet.

## Signal model (PAL driver)

Everything standard-specific lives in [src/video-driver/pal.ts](src/video-driver/pal.ts), behind the `VideoStandardDriver` interface in
[src/video-driver/videoDriver.ts](src/video-driver/videoDriver.ts). [src/video-driver/videoStandard.ts](src/video-driver/videoStandard.ts) selects the driver.

| Item | Value |
|---|---|
| Lines / frame rate | 625 lines, 25 frames (50 interlaced fields) per second, 64 µs per line |
| Levels (1 V p-p, no setup) | sync tip 0 V, blanking = black 0.3 V, peak white 1.0 V, burst ±150 mV |
| Horizontal timing (µs) | front porch 1.5, sync 4.7, breezeway 0.6, burst 2.5, back porch 1.6, active video 52.6, right blanking 0.5 |
| Vertical | equalizing pulses 2.35 µs, broad pulses 27.3 µs; burst blanking per ITU-R BT.470; VBI lines 6–22 |
| Raster | 720×576 over the 52.6 µs active line, fields 23–310 and 336–622 interlaced |
| Sync slicer | midway between sync tip and blanking (0.15 V) |

4051 select codes (PORTD & `0x38`, board level, shared by all drivers; X0–X5 are the 4051 inputs, not the SCART
connector X1):

| Code | Input | Signal |
|---|---|---|
| `0x00` | X0 `vn` | normal video (input passed through) |
| `0x08` | X1 `pr` | black level |
| `0x10` | X2 `bi` | inverted burst |
| `0x20` | X4 `vi` | inverted video (black ↔ peak white mirror) |
| `0x28` | X5 `sy` | sync tip |

The encoded signal is the clean composite through the encoder code; the decoded signal goes through the encoder
code, then the decoder code. Colour in the pictures is a visual model: an odd number of inverting stages inverts the
picture, an inverted burst flips a PAL-style hue error that alternates per line. The real 4.43 MHz subcarrier is
not modelled (it would alias on the canvases).

**Adding a standard (e.g. NTSC):** implement `VideoStandardDriver` (timing, zones, levels, raster mapping,
`layerSignalAt`, `sourceVoltageAtCycle`, `drawFrame`) using the shared helpers in `video-driver/videoDriver.ts`
(`createMuxChain`, `muxTimeline`, `layerMuxCodes`, line ranges), and select it in `video-driver/videoStandard.ts`. The panels,
scope, workers and firmware runtime only talk to the driver.

## Sources and configuration

### `public/config/sources.json`

Served from `public/`, so it can be edited (or mounted in Docker) without a rebuild:

```json
{
  "sources": [
    { "label": "PAL test card", "url": "/media/test-cards/pal-test-card.png" },
    { "label": "BBC News HD (HLS, live)", "url": "https://…/main.m3u8" }
  ],
  "playlists": [
    { "label": "M3UPT", "url": "https://raw.githubusercontent.com/LITUATUI/M3UPT/refs/heads/main/M3U/M3UPT.m3u" }
  ]
}
```

- `sources`: videos, HLS streams or still images; urls are absolute or relative to the site. They appear under
  **Sources** in the dropdown. **The first entry is the default picture**, loaded as if picked in the dropdown
  (unless ☰ **Auto-load source** is off).
- `playlists`: M3U / M3U8 channel lists, fetched as they are; each `#EXTINF` becomes an entry under its
  `group-title`. Duplicate urls are kept once (config entries win). A missing file or playlist gives no entries.

### Source kinds

| Kind | Handling |
|---|---|
| Still image (`.png` `.jpg` `.gif` `.webp` `.bmp` `.svg`) | Drawn once into the raster ([sourceRaster.ts](src/sourceRaster.ts)) and repeated every frame. |
| Video link | Played by the Original panel's `<video>` (looped, with sound unless ☰ **Sound** is off) and sampled from it. If the browser blocks autoplay with sound (no click on the page yet), it plays muted until the first click or key press on the page, which turns the sound on; every new source tries with sound again. |
| HLS (`.m3u8`) | hls.js on MSE, with audio. If the audio cannot be decoded (fatal media error, e.g. AAC in VS Code's Electron), that stream restarts video only, with a fragment loader that hides the audio streams in each TS segment; native HLS only without MSE. |
| Local file | Converted with FFmpeg WASM: `scale` + `pad` to 720×576 (lanczos), `setsar` 64:45, 25 fps, H.264 ultrafast CRF 18, audio AAC 160 kbit/s (no audio where the browser cannot decode AAC). |

Remote media must allow **CORS**, otherwise its pixels cannot be read (the status bar says so). Browsers cannot
send the `#EXTVLCOPT` headers some playlists need (origin, referrer, user agent) nor play ClearKey DRM.

### Test cards

[scripts/make-test-cards.mjs](scripts/make-test-cards.mjs) (Node, zlib only) renders the cards in
`public/media/test-cards/` with 3×3 supersampling: EBU 100/0/75/0 bars, Philips circle pattern (PM5544 style,
4:3), widescreen circle pattern (PM5644 style, anamorphic 16:9 and letterboxed), FuBK style, grey scale +
multiburst + PLUGE, crosshatch. Gratings use real frequencies for 720 pixels over 52.6 µs (0.8–4.8 MHz on the
Philips cards); circles are round for the display aspect. They are recreations of the patterns only (no logos,
photos or station names). `pal-test-card.png` is a separate image.

## Code map

```text
web/
├─ index.html, vite.config.ts, tsconfig*.json, .oxlintrc.json
├─ server.ts                 Express server for dist/ (+ /healthz), used by the Docker image
├─ Dockerfile
├─ scripts/make-test-cards.mjs
├─ public/
│  ├─ config/sources.json    source presets and playlists
│  ├─ firmware/              default encoder.hex, decoder.hex
│  ├─ media/test-cards/      test card PNGs
│  └─ ffmpeg/                FFmpeg WASM core
└─ src/
   ├─ main.tsx, App.tsx      app shell: state, source sampling, worker wiring, toolbar, menu, layout
   ├─ App.css, index.css
   ├─ video-driver/
   │  ├─ videoDriver.ts      driver interface + standard-independent helpers (4051 chain, mux timelines)
   │  ├─ pal.ts              PAL driver (signal model, sync check, frame renderer)
   │  ├─ videoStandard.ts    selected driver
   │  └─ renderWorker.ts     OffscreenCanvas renderer for one output panel
   ├─ avr-emulator/
   │  ├─ avrRuntime.ts       AT90S1200 boards (cores, ports, EEPROM, snapshots)
   │  ├─ ihex.ts             Intel HEX parse / write
   │  ├─ signalWorker.ts     firmware worker: encoder board, real-time loop, snapshots
   │  └─ decoderWorker.ts    decoder board, run in parallel one step behind the encoder
   ├─ videoSource.ts         link parsing, HLS (hls.js), sources.json + M3U loading
   ├─ sourceRaster.ts        still image → raster pixels
   ├─ media.ts               FFmpeg WASM conversion
   ├─ SourcePresetSelect.tsx memoized preset dropdown
   └─ panels/
      ├─ panelChrome.ts      shared props of movable / closable panels
      ├─ VideoPanel.tsx      original / encoded / decoded panel
      ├─ ScopePanel.tsx      frame scope, range bar, readouts
      ├─ FirmwareEmulatorPanel.tsx
      ├─ FirmwareConfig.tsx  firmware HEX selection, EEPROM editor
      ├─ FirmwareStatus.tsx  run controls, runtime metrics, CPU stats
      ├─ DocumentationPanel.tsx  documentation: repository Markdown files and pictures (lazy loaded)
      ├─ Markdown.tsx        Markdown renderer (React elements, link / image resolvers)
      ├─ markdownParse.ts    Markdown parser (GitHub-flavoured subset)
      └─ AboutPanel.tsx      about panel (credits roll) and the dancing logo
```

## Development

- **Stack:** React 19, TypeScript (strict, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `noUnusedLocals`),
  Vite, oxlint, avr8js, hls.js, @ffmpeg/ffmpeg.
- **Checks:** `npx tsc -b` and `npm run lint` must pass. Component files export only components (React fast refresh);
  shared helpers live in plain `.ts` modules.
- **Performance rules:**
  - keep the CPU cores and per-pixel work out of the main thread;
  - pass typed arrays, transfer buffers where possible;
  - avoid per-pixel allocations in `drawFrame` and the scope (scratch samples, timelines resolved once per frame);
  - memoize large lists, such as the ~1000-entry preset dropdown.
- **Firmware tests** are with the firmware (`python3 firmware/v41-encoder+decoder/tests/run_tests.py quick`, Python emulator in
  `firmware/v41-encoder+decoder/sim/`); the lab follows the same timing assumptions (`sim/harness.py` there).
- Measure performance on a production build (`npm run build && npm run preview`): React development mode adds
  heavy prop checks.

## Deployment

`npm run build` produces `dist/`. [server.ts](server.ts) (Express) serves it with an SPA fallback and a
`/healthz` endpoint on `PORT` (default 8080). The [Dockerfile](Dockerfile) builds the app in a Node 22 image and
runs the server with `tsx`; its build context is the **repository root**, because the Documentation panel bundles
`docs/` (images), `hardware/` and `firmware/` (each folder's Markdown, pictures and manifests; `sim/`, `tests/`
and `tools/` are excluded by `.dockerignore`). Scripts and a compose file are in [deployment](../deployment/README.md)
(image and container `analog-video-lab`).

The app is also published as a static site on GitHub Pages (<https://chaveiro.github.io/Analog-Video-Lab/>) by
[`.github/workflows/pages.yml`](../.github/workflows/pages.yml) on every push to `main` that touches `web/`,
`docs/`, `hardware/` or `firmware/`.
`vite.config.ts` sets `base: './'` and the app fetches its assets with relative paths, so the same build works at a
site root (Docker) and under a subpath (Pages).

## Limitations

- Emulator only: the analog board (4051, 4066, clamps, VCXO loop) is a simplified model; calibrate the slicer
  threshold, inversion and burst phase against real hardware before trusting it.
- Chroma is visual only: no real PAL subcarrier, the burst is drawn at a reduced visual rate.
- One 625-line frame models fields 1 and 2; the 4-field burst blanking cycle is not repeated.
- On slow machines the firmware runs below real time (see dropped CPU cycles); playback of heavy HD streams competes
  for the same CPU.
- Browsers hide frames of background tabs: the scope and sampling pause while the tab is not visible.
