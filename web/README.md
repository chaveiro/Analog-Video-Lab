# Analog Video Lab (web)

Browser laboratory of the **Analog Video Lab + Encoder/Decoder** project: a video laboratory for analog video
(CVBS). It generates a simulated analog video signal from any source (a picture, a video or a stream) and applies
it, in real time, to Atmel / Microchip microcontroller emulators running real firmware (Intel HEX) on simulated
electronic boards, while it processes their video signal like a real analog TV. TV signals can be chained from one
emulated device to the next (e.g. encoder → decoder). It shows the
Source TV picture, one TV screen per firmware program, a full-frame scope and the CPU state. What runs comes from the
repository's manifests: a `firmware/<folder>/firmware.json` (up to five programs) on the boards described by
`hardware/<board>/board.json`.

The lab is **board- and firmware-agnostic**: it contains no code for a particular board or firmware. It discovers
every manifest at build time and runs any of them, as long as they use what it supports (see
[Supported configurations](#supported-configurations)): an MCU profile, a board driver, a video driver and an audio
driver that are registered. Adding a board or a firmware is a matter of manifests and documentation; only a new
MCU, output stage, sound circuit or video standard needs code, as a generic profile or driver. The only firmware
named in code is the one loaded first when nothing was chosen before (`v41-encoder+decoder`).

![Analog Video Lab](../docs/img/analog-video-lab.png)

> **Emulator only.** The CPU cores are cycle-accurate for the instructions the firmware uses, but the PAL signal
> and the analog boards are a software model. Nothing here is a hardware measurement.

**Contents:** [Quick start](#quick-start) · [Supported configurations](#supported-configurations) · [Features](#features) · [Simulator workflow](#simulator-workflow) ·
[Architecture](#architecture) · [Firmware emulation](#firmware-emulation) · [Signal model](#signal-model-composite-drivers-pal-ntsc) ·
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
npm test              # regression test (headless firmware chains vs tests/regression.json)
npm run test-cards    # regenerate public/media/test-cards/*.png
```

Docker: see [deployment/README.md](../deployment/README.md) (`http://localhost:8080`).

## Supported configurations

A `firmware.json` / `board.json` pair runs with no code change when it only uses these (each a registry in `src/`):

| Manifest field | Supported | Registry |
|---|---|---|
| firmware.json `mcu` | `AT90S1200`, `ATmega88`, `ATmega16`, `ATmega168` | `emulator/mcu.ts` |
| firmware.json `input` | `source` (the Source TV picture), `none` (the board makes its own video), `tv1`..`tv5` (the program driving that screen), another program's id | `lab/labConfig.ts` |
| firmware.json `output` | `tv1`..`tv5`, one per program, 1–5 programs | `lab/labConfig.ts` |
| board.json `boardDriver` | `mux-4051` (select lines pick one of the `mux` inputs), `dac-phasor` (PORTD nibble DACs alternated by Timer1; makes its own composite), `dac-avr-ntsc` (PORTA-direction luma ladder and ring-counter colour phases, OC1A sync; makes its own composite), `dac-avga` (RGBI resistor DAC, `sync` and `vsync` outputs), `resistor-sum` (pins through their series resistors `ohms` into 75R; makes its own composite) | `drivers/board/boardDrivers.ts` |
| board.json `videoDriver` | `pal`, `ntsc` (NTSC-M: the AVR NTSC board), `avga` (RGB monitor that recovers line / field timing and the resolution from the sync pins; PAL-timed images also have a luma-only composite view, see below); `vga` is named but not implemented yet (a board naming it cannot load) | `drivers/video/videoDrivers.ts` |
| board.json `audioDriver` | `none`, `spectralInversion-cv11`, `spectralInversion-v6`, `r2rDac-phasor` (makes its own sound: Phasor, AVR TV Game, AVGA) | `drivers/audio/audioDrivers.ts` |
| board.json `keymapDriver` | `none` (default), `buttons-to-gnd` (push-to-make buttons to GND, signals `button<Name>`) | `drivers/keymap/keymapDrivers.ts` |
| firmware.json `keymap` / `keys` | ports of the board's buttons → joystick controls `up`, `down`, `left`, `right`, `a`, `b`, `start`, `select`; a control's key as a `KeyboardEvent.code` | `drivers/keymap/keymapDriver.ts` |
| board.json mux input `signal` | `video`, `black`, `invertedBurst`, `invertedVideo`, `sync`, `levelDac` (+ `dac`) | `drivers/board/mux4051.ts` (output codes: `drivers/board/boardOutput.ts`) |
| board.json pin `signal` | any name handled by the emulator (`crystalIn`, `crystalOut`, `vcxoPull`), the board driver (mux selects, comparators, digital inputs, observed outputs) or the audio driver, or a button of the keymap driver | `lab/signals.ts` and each driver's `signals` |

The Firmware Loader panel checks every manifest against these (pins, signals and their handlers); anything unsupported is
shown as a warning or, for an unknown MCU / driver / input, an error that blocks loading. To support something
new, add a generic MCU profile or driver and register it (see [Board drivers](#board-drivers),
[AVR boards](#avr-boards), [Audio drivers](#audio-drivers), [Keymap drivers](#keymap-drivers), [Signal model](#signal-model-composite-drivers-pal-ntsc)); the
boards and firmware of the repository and how to add one are described in
[hardware/README.md](../hardware/README.md) and [firmware/README.md](../firmware/README.md).

## Features

A firmware with buttons (firmware.json `keymap`, e.g. the AVR TV Game's joypad) is played from the keyboard as a
virtual joystick: arrows, Z, X, Enter, right Shift by default (see [Keymap drivers](#keymap-drivers)).

### Toolbar

Left to right. A video file can be dropped anywhere on the toolbar. Status messages slide up from the bottom of the
window, over everything, in a card with a time bar (5 s, paused while the pointer is over it) and **×**; then they
slide away. The source is chosen in the Source TV (its **Select source** menu, below).

| Control | What it does |
|---|---|
| **TV button** (left) | Shows or hides the Source TV. |
| **Screen buttons** (next to it, e.g. **Encoder**, **Decoder**) | One per TV screen of the loaded firmware, named as its panel: shows or hides that screen. |
| **Load Firmware / Start Emulation / Reset Emulation** | Follows the context, with an icon for each (folder, ▶, ↺): with no firmware loaded it glows and opens the Firmware Loader as the first panel of the page (moved there if needed, expanded); with one loaded and nothing running (no auto-start) it glows too and starts every emulator; while any runs, resets them all (flash and EEPROM reload on the next start). Each TV's ▶ / ⏸ runs or pauses its own. |

**Select source** (the Source TV's header button, an arrow into a screen, left of ⛶): opens a menu over the top of
its picture (the header then keeps only this button, ⛶ and ×; the button or Esc closes it again). It closes by itself
once the chosen source shows (an image read, a video's first frame sampled); a link or file that fails keeps it open
and gives the button a red border until a source shows. While nothing plays, the button glows (as the toolbar's
Load Firmware):

| Control | What it does |
|---|---|
| **Preset** | Entries of `public/config/sources.json` and its M3U playlists, grouped; picking one loads it at once. |
| **URL** | Always shown: any http(s) video, `.m3u8` (HLS) or image link in the text box, played as is (**Load**, or Enter; Esc closes the menu). A typed local path (`K:\…\clip.mov`, `/home/…`) opens the file picker, since pages cannot read local paths. |
| **File → Open** | Pick a local video file; it is converted in the browser (FFmpeg WASM) to 720×576, 25 fps, PAL pixel aspect, and played. While converting, the progress box (in the toolbar) shows **Cancel**. |

### Video panels

- **Source TV:** the source as loaded (still image or `<video>`), with a cross showing the point under the scope cursor (drawn inverted from the picture under it, so it shows on any background). The TV screens show the same cross: in TV view on the picture, in raw view on the full line and every line.
  Every screen has a **4:3 / 16:9** button (left of Color): the screen's shape, as a widescreen TV switches it. The
  raster (PAL 720×576, NTSC 720×480) is always the whole picture, stretched to that shape: a 16:9 source sampled into it is anamorphic
  and looks right on a 16:9 screen, squeezed on a 4:3 one. Each media loaded sets every screen (the Source TV and
  the TVs) to the shape nearest to its own (a 1280×720 video: 16:9; 4:3 until a media says otherwise); a screen's
  button changes it until the next media. Session only.
  Its **source standard** button picks how the source's composite is made (this session only); each click goes
  **Model** → **PAL** → **NTSC** → **Model**:
  - **Model** (default, dimmed): the lab's signal model of the boards' standard (the loaded firmware's, its source-side
    board's in a chain of several standards, each other board taking the picture on its own raster; PAL without
    one), with picture luminance and the standard's real subcarrier frequency (`283.75` periods per line for PAL). The scope is a sample plot of that model trace, so it can be dense: zoom to the burst and the canvas still samples the visible trace points. Its model burst is visual timing data, not studio chroma encoding.
    **Why it is faster:** nothing is encoded or decoded. The boards' inputs read the model's voltage at any instant
    (sync, blanking, picture luminance) straight from the source raster, and the TV screens of 4051 boards are drawn
    from the mux timelines by copying the source pixels the mux passes (black, sync and inverted levels drawn
    directly; colour from the RGB pixels). With an encoder, each new source frame is encoded once (about 50 ms in
    colour, 33 ms in B&W on the development VM) and every TV screen decodes its composite with the composite receiver
    (about 20–30 ms each). **What it leaves out:** the picture carries no real chroma (only the model burst), so there
    is no cross-colour, dot crawl or luma / chroma bleed, no hue or saturation effect of a scrambled or inverted
    carrier, and no TV decoder locking to a burst: use **PAL** / **NTSC** to see what a real TV shows. Model is enough
    for the 4051 boards to lock and switch (their sync and luminance timing is right).
  - **PAL** / **NTSC**: that standard's encoder, a studio encoder (`composite/compositeEncoder.ts`, below), chosen
    on its own: the source is sampled on its raster (PAL 720×576, NTSC 720×480) and the Source TV shows that composite
    as a colour TV of the same standard decodes it (the composite receiver, in its own render worker; the player plays
    on hidden). The boards get this signal whatever their own standard: their video inputs (X1 pin 20) read its
    samples (the real subcarrier on the picture, the burst), the TV screens of 4051 boards are decoded from it too
    (the encoded frame through every board's output stages, inverting paths mirroring the subcarrier with the picture,
    into the composite receiver, as a TV on the decoder's output shows it), and the scope plots its plain samples
    (aliasing shows when zoomed out). Another standard than the boards' (NTSC into a PAL board) reaches them as the
    other encoder's samples at the same times on their own time base (`drivers/video/foreignSource.ts`): their firmware
    and TVs see what a single-standard set would (no lock, the picture rolls). Without a firmware the boards'
    standard (TV screens, scope, UI refresh rate) follows the encoder picked. **Color / B&W** (left of it while an
    encoder is on) makes a colour or a black and white signal (Y' only, no burst: the TV's colour killer). A playing video source also has an
    **Audio / Muted** button: the Source TV panel's sound with an audio firmware, else the player's (☰ **Sound**).
- **One TV screen per firmware program** (`tv1`..`tv5`, in screen order), titled from the program's `name`
  (e.g. *Encoder* / *Decoder* for the V41 or CV11 encoder + decoder, *Overlay*, *Phasor*). Each picture is rebuilt only from
  the mux switching of the boards on its signal path (from the source to that program), or, for a board that makes
  its own signal (the Phasor, the AVR NTSC, the AVR TV Game) and the screens after it, decoded from its composite by
  a colour TV receiver (the screen's **Model / PAL** or **Model / NTSC** button, below). It shows STANDBY
  until the program drives a connected mux input. In **TV** view, when the receiver has no vertical lock (field sync not
  standard, e.g. the encoded signal), the picture rolls under a 10 s countdown (**Lost Sync N s**); the picture keeps
  rendering, and the warning sign (below) says how the lock stands.
- **Audio / Muted** (next to **Color / B&W**): when a board of the loaded firmware has an audio driver (CV11, V5,
  V6), the Source TV
  and every TV screen whose signal path has one get their own sound button. The source's audio follows the video
  path: a TV screen plays it through the audio driver of every board on its path (scrambled on *Encoder*,
  descrambled on *Decoder*). A board that makes its own sound (the Phasor's music) needs no source: its screen has
  a sound button and is the one heard by default. One panel is heard at a time: the Source TV at first, and unmuting another panel mutes
  the rest, so the sound is never doubled. The choice is remembered in this browser for that firmware (local storage
  `analog-video-lab:audible`; another firmware starts from its own default, e.g. the Phasor's music), so after a
  reload with **Auto-start emulators** the same panel (e.g. *Decoder*) is
  heard again (browsers keep audio paused until the first click on the page; while a screen should be heard, a
  pulsing **🔇 Click to enable sound** button in the toolbar, left of the run button, shows it until any click or key press on the page). ☰ **Sound** stays the master switch (switching a panel's audio on
  turns it on); clicking the screen of a muted panel unmutes it too (the others mute; only the button mutes). Boards without audio (V41,
  overlay) shows no button and the Source TV is always heard (also after an audio firmware muted it).
- Per panel: **TV / Raw** (visible picture, or all 625 lines including sync, burst and VBI, interlaced) and
  **Color / B&W**; on a TV screen whose signal a board makes (a generator board on its path: Phasor, AVR NTSC, AVR TV
  Game, and the screens it feeds), **Model / PAL** (**Model / NTSC** on an NTSC board) picks the TV receiver:
  - **Model** (default): the digital model receiver (`composite/modelReceiver.ts`, [below](#signal-model-composite-drivers-pal-ntsc)):
    the picture worked out from the boards' output timelines (spans of constant value, exact one-period windows), as an
    ideal digital decoder: the same syncs, lock, burst, colour and PAL delay line, but no cross-colour, dot crawl or
    filter ringing, and a picture without colour (no burst) as sharp as the board's switches. About 2–4 times faster
    (e.g. AVR TV Game 6 ms instead of 20–50 ms a frame, Phasor 11–13 ms instead of 30–40 ms on the development VM).
  - **PAL** / **NTSC** (pressed): the exact receiver (`composite/compositeReceiver.ts`): the composite sampled at 4 ×
    fsc and decoded as a TV does (comb / notch, chroma low-pass, cross-colour): what a real TV shows.
  Screens fed by 4051 boards only follow the Source TV's **Model / PAL / NTSC** instead (no button). Session only (in
  a page link: `view=<program>:tv-color-exact`).
  On a TV screen **▶ / ⏸** runs or pauses its program's MCU core alone (cyan ⏸ while it runs; the
  toolbar and the MCU Emulator panel run them all); **⛶** (or a double-click on a TV screen or bitmap source) shows it full screen, double-click again or Esc leaves; **×** closes it. A panel is never taller than
  the window below where the video row starts (the top bar, toolbar and any panel above it are measured as they
  change; at least 40% of the window): in a wide cell (e.g. a single screen in a large window) it is narrowed to fit
  and centred.
- **Showing and hiding the screens:** the TV button at the left of the toolbar shows or hides
  the Source TV; right of it one TV button per screen of the loaded firmware, named as its panel (e.g. **Encoder**, **Decoder**)
  shows or hides that screen. A closed Source TV keeps playing hidden while a firmware takes the source as its
  video input (its player feeds the boards); otherwise it is unloaded (no player, no sampling) and its TV button
  loads it again. Shown or closed is remembered in this browser (a page link's `open` says it instead), so a page
  opened with it closed does not load it either. A hidden TV screen stops drawing, while its emulator, scope trace and
  sound go on.
- **Removing a TV screen:** the × of a TV screen takes its program (emulator and board) out of the chain. The
  screens left form one linear chain in their order (the TV on its right is then fed by the one on its left) and are
  renumbered. Only the boards' inputs and outputs change: the emulators are not reset (running ones run on with
  their state, flash images and EEPROMs included). The × of the only TV screen unloads the firmware (no emulator,
  no TV screen), and the page then opens without firmware until one is loaded. Loading the firmware again from the
  Firmware Loader restores a removed one; the removal is
  remembered in this browser with the firmware (a reload keeps it) and **☰ Copy link** keeps it in `order=`. The Source TV's × hides it (and unloads it when
  no firmware takes the source).
- **TV** behaves like a receiver, with a real TV's tolerances (one sync separator for every TV screen,
  `drivers/video/composite/syncSeparator.ts`; the numbers are the standard's `receiver` block): line syncs 3.5–6.5 µs,
  any sync-level pulse of 20 µs or more counts as a broad pulse (the vertical integrator), field syncs (groups of broad
  pulses) 310–315 lines apart hold the picture, interlaced or progressive; a constant line-phase offset is accepted.
  Without that (e.g. the V41 encoded signal, which has no field sync, or the CV11 encoded signal, whose extra
  broad pulses come 16 lines after each field sync) the picture rolls at a
  random, wandering speed; lines without a line sync are shifted left/right by a random walk, while a
  line sync that comes early or late (within 8 µs, e.g. the V41 encoder v2's blocks 2.4 µs early) is
  followed like a TV's horizontal AFC does: those lines shift by that offset, steadily. **Raw** is
  never moved.
- **Warning sign** (first of the panel tools), its colour the screen's state: hidden when all is fine; **white** when
  locked but the timing is outside the standard; **orange** while the vertical sync is lost (the countdown runs);
  **red, flashing** once the countdown has run out (a TV would show NO SIGNAL; the picture is still drawn). Hovering
  gives a one-line description. The standard's tolerances (in
  `palStandard.ts`, next to each duration: 4.5–4.9 µs line syncs, 2.25–2.45 µs equalizing and 27.2–27.4 µs broad
  pulses; 5 equalizing + 5 broad + 5 equalizing pulses per field sync, interlaced 312.5-line fields; on picture
  lines a 1.2–1.52 µs front porch, a 2.02–2.48 µs burst when there is one, a 52–52.3 µs active line). Clicking it
  opens a window with the vertical hold and every departure from them (e.g. the Phasor: progressive 312-line fields,
  30 µs broad pulses, 6 pre-equalizing pulses), with a Close button (or Esc).
- The label under each picture gives the source (preset, kind, host, raster) or, on a TV screen, the output format
  with the frames its render worker draws per second (TV1 · PAL 625 / 50i · 720×576 · 25.0 fps; at most the UI
  refresh rate, 0 while paused or off screen), then the firmware, program and board it shows (TV Cabo V41 Encoder +
  Decoder · Encoder on V41).

### Firmware Loader panel

- Header: the loaded firmware, its emulators and boards (and warnings); **▼ / ▲** shows / hides the body
  (hidden by default; the toolbar's **Load Firmware** opens it expanded), **×** closes it (reopen from ☰).
- **Available firmware:** every `firmware/*/firmware.json`, found at build time (a new folder appears with no code
  change). With no firmware loaded none is selected, the **Available firmware** list and a firmware's **Load** glow
  white and the panel says
  **Select a firmware**; with one loaded it opens
  on it. Selecting one shows its description and, per program: id, input → TV screen (title), MCU, clock, the
  chosen board's board, video, audio and keymap drivers (and the keys that play its buttons), flash / EEPROM files, and a **Board** selector (every `hardware/*/board.json`; the firmware's own
  board is marked *firmware default*). The checks follow the chosen board:
  - **Pins:** every port the firmware maps (`pins`) against the board's signal on that port and against the MCU
    profile's pins (✓ matches, ⚠ board carries another signal / not wired, ✗ the MCU has no such pin).
  - **Board signals:** every board pin and mux signal and what handles it: the emulator (crystal, VCXO pull), the
    board driver (mux select, the Phasor's DACs), the board's video driver (mux inputs, comparator, digital
    inputs, observed outputs) or its audio driver.
  - **Load firmware** loads the program images named in `firmware.json` on the chosen boards (and starts them if
    emulators were running). Warnings do not block loading: a board always runs with its own wiring, so a
    firmware on a board that wires its ports differently drives whatever the board has there. Errors (unknown
    board, MCU, driver, bad inputs / outputs) block it. The last loaded firmware and boards are remembered
    (local storage `analog-video-lab:firmware`).
  - **Add to chain** adds the selected firmware after the loaded one(s), on its chosen boards: its programs get
    the next TV screens (its `tv1` becomes the first free screen, and so on), its `source` input becomes the last TV
    screen of the chain so far (e.g. the V41 *Decoder* screen feeds a chained CV11 encoder: source → TV1 → TV2 →
    TV3 → TV4), its other inputs follow the renumbering, and a firmware with no video input (the Phasor) just adds
    its screen. Boards of different standards may be chained (e.g. the AVR NTSC board feeding the overlay on a PAL
    V41; a warning says so): each board runs on its own standard and its screen shows its own, the boards downstream
    get the signal as it is (a PAL board fed NTSC does not lock, as on real hardware). A program id already in the chain gets a number (`encoder-2`, screen *Encoder 2*), so the same
    firmware can be chained again. With no firmware loaded it starts the chain: the firmware loads as it is, its
    `source` input fed by the Source TV. The button is off (its tooltip says why) when the
    chain would need more than the lab's emulators / TV screens (`MAX_EMULATORS`, 5) or has errors. Chaining does not reset the
    emulators already loaded (they run on; the new ones start if they run). **Load firmware** starts a new
    chain (new emulators); the chain is remembered like a single firmware.
- **Loaded → Flash images:** per program, the image in use (the `firmware.json` file or an uploaded HEX), **Use
  <file>** to go back to it, **Upload HEX**. A new image for a running program reprograms its flash and resets it
  (EEPROM kept).
- **Loaded → EEPROM Load / Edit:** one editor per program (size from the MCU profile), side by side (stacked on
  narrow screens): compact hex dump (row address + 8, 16, 32 or 64 bytes, as many as fit the width; **ASCII**, on by default, shows
  each row's bytes as text left of it, non-printable ones as `·`), the Intel HEX text (collapsed by default; **Apply HEX**),
  upload / save `.eep.hex`, **Apply to running AVR**. A dot on the menu item marks edits not yet in a running board.

### MCU Emulator panel

- Header: the loaded firmware, its emulators (MCU), its boards' video and audio drivers, the keys of its buttons; **▶ / ⏸ <program>** per program (run /
  pause, state kept; a paused board keeps driving its last mux input, so its screen and trace show that latched input
  over the whole frame), **↺ Reset** (drop every board), **▼ / ▲** (show / hide the status area, hidden by default),
  **×** (close; reopen from ☰).
- **Running status → Runtime:** firmware frame rate, **UI refresh rate** selector (the boards' standard's field rate, its frame rate (default), 15, 10, 5, 1 fps:
  PAL 50 / 25, NTSC 59.94 / 29.97),
  dropped UI frames, dropped CPU cycles, mux switches per frame of each program. Rendered only while shown (the
  status area open on this item, the panel not closed).
- **Running status → CPU stats** (only while shown: otherwise the boards do not take their CPU state at all; the
  UI sends `details` to the firmware worker) (one column per program, two per row): VALID / NO VALID VIDEO, port writes, MCU,
  clock, board and screen, PC, opcode, cycles, hardware stack depth / deepest / overflows, clock error (ppm),
  watchdog resets, TIMER0, TIFR / TIMSK, EEAR / EEDR, SREG flags, the mux input the select lines pick (channel and
  board signal), every MCU port (from the MCU profile) with DDR and its bits named by the board (`board.json` signal;
  description and the firmware's expected signal in the tooltip, mismatches outlined), 32 registers.

### Scope panel

- **▢ Maximize** (left of × in the header) fills the browser window with the scope; the trace takes the free
  height (its canvas resolution follows). **❐ Restore** or **Esc** brings it back.
- CPU: the scope draws only while its trace is on screen (scrolled out of view it stops, an IntersectionObserver
  resumes it); closed (×), it computes no traces at all.
- One continuous trace of the whole frame (625 lines × 64 µs ≈ 40 ms) for **Source TV** (while it is loaded) and **every TV screen**
  (one checkbox each in the left menu, labelled with the screen title; a screen's trace is drawn while its program
  outputs valid video), with line zones shaded (front porch, sync tip, breezeway, burst,
  back porch, active video, right blanking) and line boundaries marked. With an encoder on the Source TV (**PAL** / **NTSC**) the traces
  start from the encoder's samples (each point shows the 4 fsc sample holding that time: the subcarrier aliases when
  zoomed out, a line shows its cycles); another standard's than the boards' is plotted on their time axis, as they
  get it.
- Zoom from the full frame down to 5 µs (a few burst cycles): mouse wheel (around the pointer), **double-click** a line (zoom to
  that line), drag to pan, or the **range bar** (two knobs for the left and right edge, drag the window between
  them, click the track to centre it, **Full frame** to reset).
- Touch: **pinch** to zoom (around the point between the fingers), one-finger drag to pan (the readout follows the
  finger and stays where it lifts), **double-tap** to zoom to a line; the range bar has bigger knobs on touch screens.
- Axis: start and end of the view (`Line 250 · 0.00 µs` … `Line 250 · 64.00 µs`); the centre readout gives frame
  time (ms), line, position in the line (µs), line type (e.g. *Visible Image*, *Field Vertical Synch pulses*), line
  zone and the voltage of each trace with its level name (sync, blanking, black, peak white). Each item has its own
  fixed-width cell (a value changing length does not move the others); the cells wrap onto more lines when the
  panel is narrow.
- **Show** group (left menu): **Show video** (on by default) draws the video traces and their voltages; **Show
  audio** (when the source is a video, or a firmware makes its own sound): the Source TV's audio with any firmware
  (switching it on routes the player into Web Audio; media that plays is readable there, as remote links load with
  CORS), each TV's when the firmware handles audio: the
  last 40 ms of each trace's audio, drawn under the video on the same time axis, in the trace's colour (1 px).
  With video too, the volt scale runs from −1.5 V to peak white: full-scale audio spans −1.5 to −0.5 V (centre −1 V, a
  faint zero line); with only video or only audio shown, the scale is 0..1 V and that one fills the height. The
  readout gives each trace's audio as 1 V peak to peak (±0.5 V). The audio comes from
  an analyser on each panel's audio before its mute, so muted panels show too (silence while the audio context
  is suspended, before the first click on the page). **Show PAL guidelines** / **Show NTSC guidelines**: each
  standard's line zones shaded behind the traces (front porch, sync, breezeway, colour burst, back porch, active
  video). The scope's standard (the lab's, chosen as for the scope itself) is ticked by default; a click overrides the
  choice (the other one, both or none) until the scope's standard changes. Another standard's zones are laid on the
  scope's time axis with its own line length from the frame start, as a board of that standard sees the time (they
  drift against the scope's lines); with none, only the grid stays.

### Layout

- **Scrolling:** the top bar (logo, ☰) scrolls away with the page; the toolbar then stays at the top of the
  window.
- **Icons:** every panel has its icon top left of its header, in the colour of its name (Firmware Loader: a chip with
  an upload arrow; MCU Emulator: a chip with ▶; Scope: a scope screen; the Source TV and the TV screens: the TV of
  the toolbar buttons; Documentation: a page; About: ⓘ), as far from the panel's top as from its left; the ☰ menu
  items show the same icons at the size of their text (Sound: a speaker; Auto-load source: the TV; Auto-start
  emulators: ▶; Copy link: chain links).
- **Buttons:** an on / off button (PAL, sound, ▶ / ⏸ on a TV, the toolbar TV buttons, EEPROM ASCII, Scope
  maximize) has a cyan border while on; off, the default border and grey text (a muted sound: a red border). Under
  the mouse every enabled button is drawn lighter; on touch screens no hover effect stays after a tap. When a panel's
  buttons do not fit beside its name (the name would get less than half the header), they move to a line of their own
  below it; ⛶ / ▼ and × stay top right.
- ☰ menu: show / hide the Firmware Loader panel, the MCU Emulator, the Scope, the **Documentation** and **About**
  (the Scope's open / closed state is remembered across reloads, local storage `analog-video-lab:scope`, open by default);
  **Sound** turns the source's sound on or off. The player's own mute button changes it too, and this
  browser remembers it across reloads (local storage `analog-video-lab:sound`, on by default).
  **Auto-load source** shows the link loaded last in this browser (a preset or a typed link; local files are not
  kept), else the first preset, when the page opens, and **Auto-start emulators** starts
  the loaded firmware's emulators when the page opens. Both are on by default and remembered the same way
  (`analog-video-lab:auto-load`, `analog-video-lab:auto-start`; the last link: `analog-video-lab:source`).
- **Page links** (`web/src/app/pageLink.ts`): the set-up after the `#` of the address, read when the page opens (edit
  it, then reload). A page opened with any of these parameters is in *link mode*: it reads nothing of this browser's
  memory and stores nothing (what the link does not say takes the app's defaults), so a later visit without them
  is as before. **☰ Copy link** puts the current set-up on the clipboard as such a link (a local video file cannot
  be in it), to open the lab exactly as it is in another browser.
  - `firmware=<folder>` (a folder name under `firmware/`, e.g. `phasor`, `v41-encoder+decoder`), or a chain
    `firmware=v41-encoder+decoder,cv11-encoder+decoder` (each folder chained after the one before): loaded, and its
    emulators started at once, whatever **Auto-start emulators** says. An unknown name is reported in the status
    line and the default firmware loads instead.
  - `boards=<link>:<program id>:<board>,...` board choices (link = position in the chain, from 0);
    `order=<program id>,...` the programs left in the chain after dragging TV screens or closing them with their ×,
    in screen order (see below; without it, as the firmware wires them).
  - `open=<names>`: the panels shown, `firmware`, `emulator` (or `mcu`), `scope`, `source` (the Source TV and its
    controls), `documentation` (or `docs`), `about`, `all` (the first four) or `none`. Without it a firmware link
    shows only the TV screens, any other link every panel.
  - `closed=<program id>,...` TV screens hidden with their toolbar TV button; `view=<program id>:<tv|raw>-<color|bw>[-exact],...` TV
    views (`-exact`: the exact PAL / NTSC receiver instead of Model); `audio=<source|program id|none>` the panel heard; `source=<url>` the source link (left out while the Source TV is unloaded: closed, with no firmware taking the
    source; neither is it then the heard panel; a link without it loads no source: the Source TV says NO SOURCE until
    one is picked); `layout=<sections>` the
    page panels' order (`firmware,emulator,videos,scope`); `fps=<n>` the UI refresh rate (50, 59.94 or 60: the field rate; 25, 29.97 or 30: the
    frame rate; 15, 10, 5, 1; only read: **Copy link**
    leaves it out).
  - E.g. `#firmware=phasor&open=all` starts the Phasor with the four page panels shown.
- **Documentation** is a full-height panel over the page that reads the repository's own Markdown files where
  they are (bundled at build time, never copied). The menu on the left is a tree of three sections:
  - **Analog Video Lab**: the [root README](../README.md) with its chapters, then this README and
    [deployment/README.md](../deployment/README.md);
  - **Firmware**: [firmware/README.md](../firmware/README.md), then every `firmware/<firmware>/` folder (in the
    order of its board): its README, then its other Markdown files (e.g.
    [PROTOCOL.md](../firmware/v41-encoder+decoder/PROTOCOL.md));
  - **Hardware**: [hardware/README.md](../hardware/README.md), then every `hardware/<board>/` folder (boards
    that run the most firmware first);

  and **About** last (opens the About panel). Every document lists its chapters (`##`, with their `###`). The
  open document, the chapter being read (followed while the text scrolls) and their parents are highlighted
  and expanded; the rest is collapsed, and ▸ / ▾ expands or collapses a branch without opening it. Folders are
  found at build time, so a new board or firmware appears without code changes. Above a board or firmware text
  a header from the folder's `board.json` / `firmware.json` gives the description and links
  the board to its firmware (a board also shows its video and audio drivers; a firmware its board and emulators:
  input → output screen, MCU, clock, board). Links between these files or to their folders open in the panel; other repository files open
  on GitHub and pictures full size, in a new tab. × or Esc closes it. The files are bundled at build time
  (`import.meta.glob`), so editing them and rebuilding updates the panel.
- **About** is a full-height panel over the page: the
  logo's PAL line dancing, faster on hover, and the project credits scrolling in green; the scroll keeps going
  under the pointer, the wheel or a drag with the mouse or a finger scrolls it (it resumes shortly after), links
  open in a new tab, × or Esc closes it. The top-left logo dances on hover
  and opens About when clicked.
- Panels start in the order Firmware Loader, MCU Emulator, video row, Scope. Drag a panel header to move the video row (by the ⠿ grip at the start of a video header), Firmware Loader, MCU Emulator or Scope above or below each other: while
  dragging, a dashed line marks every gap where it can go (below the toolbar, between panels, after the last one) and
  a cyan line the one it will drop into (releasing it anywhere on the page, e.g. below the last gap, drops it there).
- **Reordering the TV screens:** drag a TV screen by its header onto the left or right half of another TV screen (a
  cyan line shows where it goes; the right half of the last one puts it at the end). The screens then form one
  linear chain in their new order: TV1 is fed by the source, every other TV by the TV on its left (a firmware with no
  video input, the Phasor, keeps none and feeds the TV on its right), and the screens are renumbered TV1, TV2, … in
  that order. Only the boards' inputs and outputs change: the emulators are not reset (running ones run on with
  their state; a board that gets a new input may take a field or two to lock to it). The order is remembered in this
  browser with the firmware (a reload keeps it; loading a firmware starts from its own wiring); **☰ Copy link**
  keeps it (`order=`).

## Simulator workflow

The signal travels through the same chain as on the real boards. Nothing downstream of the source is drawn
from the source picture directly: every TV screen shows only the mux output selected by the firmware of the boards
on its signal path. The example below is the default firmware, the V41 encoder (`source` → `tv1`, *Encoder*) and
decoder (`encoder` → `tv2`, *Decoder*); any firmware.json chain of up to five programs works the same way.

**X1 pin 20** is each board's video input: pin 20 (composite video in) of the input SCART connector X1 (see
[hardware/v41/README.md](../hardware/v41/README.md)). The encoder receives the source there, the decoder the encoder's
output. It is not the 4051 input X1 (`pr`, black level) in the mux table below.

```mermaid
flowchart TD
  SRC["Source<br/>test card · image · file · link · HLS"] --> RASTER["RGBA raster of the source standard<br/>(sampled at ≤ its frame rate)"]
  RASTER --> CLEAN["Clean PAL composite<br/>compositeSignal.ts cleanSignalAt(line, u)"]
  CLEAN -->|"X1 pin 20 · sync slicer → ACO"| ENC["Encoder AT90S1200<br/>encoder-v2.hex + EEPROM"]
  ENC -->|"OUT PORTD (PD3–PD5)"| ENCMUX["Encoder 4051<br/>vn · pr · bi · vi · sy"]
  CLEAN --> ENCMUX
  ENCMUX -->|"encoded CVBS"| ENCOUT["Encoded picture + trace"]
  ENCMUX -->|"X1 pin 20 · sync slicer → ACO"| DEC["Decoder AT90S1200<br/>decoder.hex + EEPROM"]
  DEC -->|"OUT PORTD (PD3–PD5)"| DECMUX["Decoder 4051"]
  ENCMUX --> DECMUX
  DECMUX -->|"decoded CVBS"| DECOUT["Decoded picture + trace"]
```

Step by step:

1. **Source → raster.** The raster is the source standard's (the Source TV encoder's, else the boards': PAL 720×576,
   NTSC 720×480). A still image is drawn once into it (again when the standard changes); a video is sampled from the
   Source TV panel's `<video>` with `requestAnimationFrame`, at most at that standard's frame rate (PAL 25, NTSC
   29.97 fps) and the UI refresh rate (another standard's raster from the next sample on, the player plays on; until
   then the encoder and the firmware worker ignore a frame still on the previous raster).
   The RGBA pixels go to the firmware worker, the render workers and the scope. When the source changes, this frame
   is dropped first (`source` message with `pixels: null`, as when the page opens: the default grey picture), so
   nothing keeps showing the previous source's last frame while the new one loads.
2. **Raster → clean composite.** The PAL driver turns any `(line, u)` point (line 1–625, `u` = 0..1 of the 64 µs
   line) into a voltage: sync and equalizing / broad pulses, burst, blanking, black and Rec. 601 luminance of the
   raster pixel shown at that point (fields interlaced: lines 23–310 → even rows, 336–622 → odd rows). With an
   encoder on the Source TV (**PAL** / **NTSC**), that standard's encoder makes the frame instead (an encoder worker, below), and every point
   is one of its samples.
3. **Encoder input.** When the encoder firmware reads `ACSR`, the comparator output `ACO` is the clean composite at
   the encoder's own clock time compared with the sync slice level (midway between sync tip and blanking).
4. **Encoder output.** Every port write is recorded; a write to a port carrying the board's mux select lines (V41:
   PD3–PD5, from `board.json`) records a mux switch: the board signal on the selected channel (`video`, `black`,
   ...) and its time. The encoded signal at any point is the mux output for the switch in force at that time.
5. **Decoder input.** The decoder's comparator sees the **encoder mux output**: the encoder switches are replayed
   up to the decoder's clock time (plus one cycle of mux settling), and the clean composite is passed through that
   stage before slicing.
6. **Decoder output.** The decoder's switches select its own 4051, whose inputs carry the encoded signal: the
   decoded signal is the clean composite through both mux stages (encoder, then decoder).
7. **Display.** Snapshots carry the last frame of mux switches of each board as typed arrays. Each TV screen's render
   worker draws its chain (the boards from the source to it); the scope evaluates the same functions for its traces
   and readouts, so a readout always equals the plotted trace.

A board that makes its own signal (`input: "none"`, board driver `generator`, e.g. the Phasor) has no steps 1–5:
its board driver records the DAC levels it outputs (`levelPair`: two levels alternated by Timer1 at the colour
subcarrier), and its TV screen is decoded from that composite by a TV receiver instead of from the source raster:
the digital model receiver (`modelReceiver.ts`, the screen's **Model**) or the exact one (`compositeReceiver.ts`, its
**PAL** / **NTSC**), both with sync separation, burst-locked colour and the PAL delay line. The AVR NTSC board
(ATmega16, `dac-avr-ntsc`) does the same in NTSC: its output is a `levelWave` (the four voltages of its ring
counter's states, one CPU cycle each).

```mermaid
flowchart TD
  PH["Phasor ATmega88<br/>flash.hex + EEPROM"] -->|"OUT PORTD · Timer1 OC1A / OC1B"| DAC["dac-phasor board driver<br/>level pairs"]
  PH -->|"OUT PORTC"| SND["r2rDac-phasor<br/>sound"]
  DAC -->|"output timeline"| MRX["modelReceiver.ts (Model)<br/>spans · one-period windows"]
  DAC -->|"composite samples"| RX["compositeReceiver.ts (PAL)<br/>sync · burst · U/V · delay line"]
  MRX --> TV["Phasor picture + trace"]
  RX --> TV
```

## Architecture

### Threads and messages

```mermaid
flowchart LR
  subgraph Main["Main thread (React)"]
    APP["App.tsx · lab/useLabRuntime.ts<br/>state · source sampling · toolbar"]
    VID["VideoPanel × (1 + programs) · ScopePanel<br/>FirmwarePanel · FirmwareEmulatorPanel"]
    PLAYER["video element + hls.js"]
  end
  subgraph LW["labWorker.ts"]
    LOOP["real-time loop · signal path · snapshots"]
  end
  subgraph B1["boardWorker.ts (program 1, e.g. encoder)"]
    BD1["avrBoard.ts"]
  end
  subgraph B2["boardWorker.ts (program 2, e.g. decoder)"]
    BD2["avrBoard.ts"]
  end
  subgraph R["renderWorker.ts (one per TV screen, and the Source TV on PAL)"]
    C1["OffscreenCanvas"]
  end
  ENCW["encoderWorker.ts<br/>(source on PAL)"]
  FF["FFmpeg WASM worker"]

  PLAYER -->|"frames"| APP
  APP -->|"configure · start · stop · reset · source · fps · eeprom · firmware · renderer · encoder · ack"| LW
  LW -->|"snapshot (typed arrays transferred)"| APP
  APP -->|"encode (latest frame) · subscribe"| ENCW
  ENCW -->|"encoded frame (MessageChannel)"| LW
  ENCW -->|"encoded frame (MessageChannel)"| R
  LW -->|"start · step (upstream mux switches) · snapshot · source · eeprom · firmware"| B1
  LW -->|"start · step · snapshot · …"| B2
  B1 -->|"stepped (its mux switches) · snapshot"| LW
  B2 -->|"stepped · snapshot"| LW
  LW -->|"timelines (MessageChannel)"| R
  APP -->|"canvas · source · view (driver, chain)"| R
  APP -->|"file"| FF
  FF -->|"MP4 blob"| APP
```

- **Main thread:** React UI, source loading and sampling, the scope (drawn on a normal canvas). It never runs the
  CPU cores or the per-pixel frame model. `lab/useLabRuntime.ts` loads the firmware and talks to the firmware worker;
  the panels only see program ids, names and snapshots.
- **labWorker.ts:** the firmware worker: the real-time loop, the signal path between the boards and the snapshots.
  It runs no CPU itself.
- **encoderWorker.ts (source on PAL):** the page's source encoder (`lab/useSourceEncoder.ts`): encodes each source
  frame once with the standard's encoder (tens of ms a frame) and sends the composite over its own `MessageChannel`
  to every subscriber: the firmware worker (a copy for each board worker) and the render worker of every screen
  (the Source TV and the TVs), so no screen encodes it again. One request is in flight; the UI then asks again with
  the latest frame, so frames that come faster than they encode are dropped. A new subscriber gets the last frame at
  once.
- **boardWorker.ts (one per program, up to five):** one board each. A step brings the source time to run to and the
  mux switches of every board upstream of it for that span (its video input), so the boards of a chain run in
  parallel, each a step behind the board feeding it.
- **renderWorker.ts (one per TV screen):** draws the end of its chain with the boards' video driver
  (`drawFrame`, with the screen's view: TV / raw, colour / B&W, Model / exact receiver) on an OffscreenCanvas transferred from the panel. Mux timelines reach it directly from the firmware
  worker over a `MessageChannel`, bypassing the UI thread; draws are coalesced so a late draw renders the newest
  frame, never a backlog. While its canvas is off screen (an `IntersectionObserver` in the panel sends `visible`)
  it draws nothing; back on screen it draws the latest frame at once. A picture without vertical hold rolls on in
  time: when nothing new arrives for 40 ms (every board paused on a still image sends no timelines and no source
  frames), the worker draws it again, so it keeps rolling instead of stopping mid-roll. The Source TV with an encoder on has one too (an
  empty chain, no timelines): it decodes the page encoder's frames with the composite receiver. A screen of another
  standard than the encoder's takes the frame resampled onto its own (`foreignSource.ts`, once per frame). With an encoder signal
  no screen gets the raster (no copy per source frame). The UI hears of a change of vertical lock at once, of changed
  notes (the warning sign's details) at most once a second: a signal whose measured departures differ frame by frame
  would otherwise re-render its panel on every frame.
- **FFmpeg worker:** `@ffmpeg/ffmpeg` with the core in `public/ffmpeg/` (loaded through blob URLs); conversions are queued.

### One frame through the system

```mermaid
sequenceDiagram
  participant UI as Main thread
  participant LW as labWorker
  participant B1 as boardWorker (source → tv1)
  participant B2 as boardWorker (tv1 → tv2)
  participant RW as renderWorkers
  loop every 10 ms
    LW->>B1: step k (until)
    B1->>B1: runs up to source time
    B1-->>LW: stepped k (its mux switches)
    LW->>B2: step k (until, B1 switches)
    B2->>B2: runs up to the same source time
    B2-->>LW: stepped k
  end
  LW->>B1: snapshot (last step every board finished)
  LW->>B2: snapshot (same step)
  B1-->>LW: board snapshot
  B2-->>LW: board snapshot
  LW->>RW: timelines (copy)
  LW->>UI: snapshot (timelines transferred, CPU status, metrics)
  RW->>RW: drawFrame (the chain of its screen)
  UI->>UI: React render (status, scope)
  UI-->>LW: ack (after two animation frames)
  Note over LW,UI: next snapshot only after ack and the UI refresh interval
```

### Worker protocol

| Message (UI → labWorker) | Payload | Effect |
|---|---|---|
| `configure` | video driver name, programs (`RuntimeProgram`: id, MCU, clockHz, HEX, EEPROM, board wiring, chain, start phase) | Drops running boards; used when the boards are created. |
| `start` / `stop` | optional program `id` | Start or pause one program or all; `start` creates the board workers on first use. |
| `reset` | – | Drop every board, counters and the loop. |
| `source` | RGBA `ArrayBuffer` (transferred), or `null` = no source; `signal` (`model`, or the encoder's `color` / `bw`) | New source raster; `null` drops it (default grey picture). Model: a copy of the raster goes to every board. Encoder: every board gets the page encoder's composite of it (`encoder` port), when encoded. |
| `fps` | UI refresh rate | Snapshot rate. |
| `details` | `status` | Whether snapshots carry each board's CPU state (on only while CPU stats are shown). |
| `ack` | – | The last snapshot has been drawn; another may be sent. |
| `renderer` | screen (program id), `MessagePort` | Connect a render worker; a snapshot is forced so it draws at once. |
| `encoder` | `MessagePort` | The page's source encoder's frames (`EncodedFrame`: driver, colour mode, composite); the boards get the one of the current signal and driver. |
| `eeprom` | program id, bytes | Write into the running board's EEPROM (seen on its next EEPROM read). |
| `firmware` | program id, Intel HEX | Reprogram flash and reset that board (EEPROM kept). |
| `controls` | control bits (`JOYSTICK_CONTROLS` index) | The virtual joystick controls held down: every board worker gets them (boards created later too). |
| `rewire` | programs (`RuntimeProgram[]`: the new chains) | Change the chains without a reset (TV order, a removed TV): kept boards get their new input stages, new boards start, removed ones stop. Applied between steps (after the steps in flight). |

The worker answers with `snapshot` messages (`LabSnapshot`: per program id a `BoardSnapshot` – last-frame output
timeline (mux switches, DC levels, level pairs; a generator board adds its clock and the frame's seam), CPU status,
port write count, valid-video flag, audio controls – plus firmware fps and dropped cycles), `droppedFrames` and the
run state, or `error` (a board worker failed, e.g. a board.json naming an unknown board driver: the UI stops the lab
and shows the message as *Firmware worker error*).

| Message (UI → renderWorker) | Payload |
|---|---|
| `canvas` | `OffscreenCanvas` (transferred once) |
| `channel` | `MessagePort` that receives `{ type: 'timelines', timelines }` (by program id) from the firmware worker |
| `source` | RGBA `ArrayBuffer`, or `null` = no source (default grey picture) |
| `visible` | `on`: the screen's canvas is on screen (off screen nothing is drawn) |
| `view` | video driver name, screen (program id, `source` for the Source TV), chain (program ids from the source to the screen), display mode (`tv` / `raw`), colour mode (`color` / `bw`), source `signal` |

The render worker answers `lock` (`vertical`: the TV receiver's vertical hold, `null` in raw view; `notes`: where the
signal departs from the standard's tolerances, for the warning sign) when either changes, and every second `fps`
(frames it drew in that second, for the label under the screen). The panel re-renders on a change of the notes only.

| Message (labWorker → boardWorker) | Payload | Effect |
|---|---|---|
| `start` | `BoardConfig` (with `feeds`: a board downstream reads its output switches; without one none are collected), video driver name, source (`pixels` raster or `encoded` frame buffers) | Create the board. |
| `step` | step number, `until`, `length`, `run`, one `OutputWrites` per upstream board (typed arrays, transferred) | Feed the inputs, run to `until` if `run`; answers `stepped` with its own output switches. |
| `snapshot` | `until`, `frozen` (paused), `status` (take the CPU state) | Answers with the board's state at the end of the step that reached `until` (when frozen, its latched video input over the whole frame). |
| `rewire` | `inputStages`, `feeds` | The board's video input now has that many upstream stages, and whether a board downstream reads its switches (board, CPU and output carry on). |
| `source` | `pixels` (raster, signal model) or `encoded` (the encoder's frame, Float32Array samples) | The board's video input source (`SourceInput`). |
| `eeprom` / `firmware` / `controls` | as from the UI | For that board (`controls`: its keymap buttons). |

### Real-time loop and back-pressure

- The source time axis is the video driver's: PAL counts 10 cycles per µs, so a 64 µs line is 640 cycles and a
  frame 400 000 cycles (40 ms). A board runs `cyclesPerSecond / clockHz` source cycles per CPU cycle (1 at 10 MHz).
- Every 10 ms the worker adds the elapsed time (capped at 100 ms) × 10 000 cycles/ms to an accumulator and steps
  the source time by up to **one frame** per tick. If it falls further behind, the excess is counted as **dropped
  CPU cycles** and skipped (never carried over), so a slow machine runs slower than real time instead of freezing.
- A step goes to a board once every board upstream of it has finished it. At most 2 + the chain depth steps are
  in flight; beyond that the loop waits, so a chain runs at the speed of its slowest board.
- A tick later than 34 ms counts as a **dropped UI frame**. The firmware frame rate shows the achieved speed.
- Snapshots are sent at the UI refresh rate and only after the UI acknowledged the previous one. Typed arrays
  are transferred to the UI and copied to the render ports; there are no per-event objects in messages.

### Loading a firmware: call flow

The code has no classes: each part is a factory (`createX` returning an object of functions, e.g. `createBoard` →
`Board`, `createCompositeDriver` → `CompositeVideoDriver`), a React hook (`useX`) or a worker module, and every
driver family has a registry looked up by the name a manifest gives. A load resolves and checks the manifests on the
main thread; the emulators and the screens only start when the firmware runs.

```mermaid
sequenceDiagram
  autonumber
  participant FP as FirmwarePanel / App (page link, stored firmware)
  participant RT as useLabRuntime (lab/)
  participant LC as labConfig (lab/)
  participant MF as manifests (lab/)
  participant REG as driver registries
  participant LW as labWorker (runtime/)
  participant BW as boardWorker × programs
  participant VP as VideoPanel ScreenCanvas
  participant RW as renderWorker × screens
  FP->>RT: loadFirmware(folder, boards) / chainFirmware / loadChain(links)
  RT->>LC: resolveLinks → chainEntry(links) → arrangeChain(entry, order)
  LC->>MF: firmwareEntry(folder), BOARDS (firmware.json / board.json, glob at build time)
  RT->>LC: resolveLab(entry, overrides) → LabConfig { programs: LabProgram[], issues }
  LC->>REG: mcuProfile, boardDriverNamed, videoDriverNamed, audioDriverNamed, keymapDriverNamed
  LC->>LC: boardWiring(board) → BoardWiring · checkPins, checkSignals, checkKeymap → issues
  RT->>MF: readImages → readFirmwareFile (flash .hex, EEPROM .hex, lazy)
  RT-->>FP: LoadedFirmware (lab, hex, eeprom) · status line
  FP->>RT: start()
  RT->>LW: new Worker · configure(videoDriver, runtimePrograms(lab, hex, eeprom)) · fps · source · encoder port
  RT->>LW: start
  LW->>BW: new Worker per program · start(BoardConfig, driver name, source)
  BW->>REG: createBoard: videoDriverFor, mcuProfile, boardDriverNamed(...).create(wiring, mcu), keymapDriverNamed
  loop real-time loop (see above)
    LW->>BW: step / snapshot
    BW-->>LW: stepped (OutputWrites) / snapshot (BoardSnapshot)
  end
  VP->>RW: new Worker · canvas · view (driver, chain, display, colour, decoding)
  VP->>RT: connectRenderer(screen, port) → labWorker renderer
  LW->>RW: timelines (per program id)
  RW->>REG: videoDriverFor(view.driver).drawFrame(...)
  Note over RW,REG: composite driver: mux chains → muxRenderer · generator chains → modelReceiver (Model) or compositeReceiver (PAL / NTSC) · encoded source → compositeReceiver
```

Which driver each manifest field selects, who looks it up, and where it runs:

```mermaid
flowchart LR
  FW["firmware.json program<br/>mcu · clockHz · board · pins · keymap"] --> MCU["mcuProfile (emulator/mcu.ts)"]
  FW --> BJ["board.json<br/>boardDriver · videoDriver · audioDriver · keymapDriver · pins · mux"]
  BJ --> BD["boardDriverNamed (drivers/board/boardDrivers.ts)<br/>mux-4051 · dac-phasor · dac-avr-ntsc · dac-avga · resistor-sum"]
  BJ --> VD["videoDriverFor (drivers/video/videoDrivers.ts)<br/>pal · ntsc · avga (vga planned)"]
  BJ --> AD["audioDriverNamed (drivers/audio/audioDrivers.ts)<br/>spectralInversion-cv11 / -v6 · r2rDac-phasor"]
  BJ --> KD["keymapDriverNamed (drivers/keymap/keymapDrivers.ts)<br/>buttons-to-gnd"]
  BJ --> WR["boardWiring (lab/wiring.ts) → BoardWiring"]
  MCU --> CHECK["resolveLab checks (main thread)"]
  BD --> CHECK
  VD --> CHECK
  AD --> CHECK
  KD --> CHECK
  MCU --> BOARD["createBoard (boardWorker)"]
  BD --> BOARD
  WR --> BOARD
  KD --> BOARD
  VD --> BOARD
  VD --> SCREEN["drawFrame (renderWorker) · signalAt (ScopePanel) · encode (encoderWorker)"]
  AD --> AUDIO["useLabAudio → audioWorklet createProcessor()"]
```

A new driver of any family is one module and one registry entry; `resolveLab` reports a name no registry knows as
an error before anything runs.

### Running: every driver at work

Once the firmware runs, each driver family is called from where its data is: the board, keymap and video-input parts
inside the board workers, every emulated cycle; the video driver's screens in the render workers and the scope on the
main thread, on each snapshot; the audio drivers in the AudioWorklet, on each audio block.

```mermaid
flowchart TB
  subgraph MAIN["Main thread"]
    JOY["useJoystickKeys<br/>keys held → control bits"]
    SRC["useSourceMedia<br/>source frames (RGBA)"]
    ENC["useSourceEncoder → encoderWorker<br/>composite.encode (PAL / NTSC source)"]
    SCOPE["ScopePanel<br/>composite.signalAt(chain, line, u)"]
    AUD["useLabAudio<br/>AudioWorkletNode per screen"]
  end
  subgraph LW["labWorker (runtime/)"]
    LOOP["real-time loop: step · snapshot"]
  end
  subgraph BW["boardWorker × programs"]
    CPU["createBoard · AVR core (mcuProfile timing)"]
    OUT["BoardOutput.output(state)<br/>board driver: code, level, pair, wave"]
    IN["board inputs: boardDriver.comparator / digitalInput (InputSlicer)<br/>on composite.inputVoltageAtCycle(source, time, upstream stages)"]
    KEYS["keymapDriver.pinLevel(pressed, port bit)<br/>buttons read by the firmware"]
    LOG["EventLog → OutputTimeline · audio controls"]
  end
  subgraph RW["renderWorker × screens"]
    DRAW["videoDriver.drawFrame(chain, source, view)<br/>muxRenderer · modelReceiver · compositeReceiver"]
  end
  subgraph AW["audioWorklet × screens"]
    PROC["AudioDriver.createProcessor().step(...)<br/>per board on the screen's path"]
  end
  SRC -->|"source (model raster)"| LOOP
  ENC -->|"encoded frame port"| LOOP
  JOY -->|"controls"| LOOP
  LOOP -->|"step (until, upstream OutputWrites) · source · controls"| CPU
  CPU -->|"port / DDR / timer writes"| OUT
  IN -->|"comparator bits, digital pins"| CPU
  KEYS -->|"pin levels"| CPU
  OUT --> LOG
  LOG -->|"stepped (OutputWrites) · snapshot (BoardSnapshot)"| LOOP
  LOOP -->|"timelines (MessagePort)"| DRAW
  LOOP -->|"LabSnapshot"| SCOPE
  LOOP -->|"LabSnapshot (audio controls)"| AUD
  AUD -->|"controls · source audio"| PROC
```

| Driver family | Called by | When | Calls (contract) |
|---|---|---|---|
| MCU profile (`emulator/mcu.ts`) | `createBoard` | once per board, then every instruction | sizes, I/O map, timer / interrupt / sleep timing |
| Board driver (`drivers/board/`) | `createBoard` (board worker) | `create(wiring, mcu)` once; `output(state)` on every watched port, DDR or timer change; `comparator` / `digitalInput` slicers on every read of an input pin | `BoardOutput` {`active`, `watchedPorts`, `watchedDdrs`, `watchesTimers`, `edgePins`, `writeDelayCycles`, `output`, `channel`}; `InputSlicer` |
| Keymap driver (`drivers/keymap/`) | `createBoard` | every read of a keymap port (the controls come from `useJoystickKeys` → `lab.setControls` → `controls` messages) | `pinLevel(pressed, driven)`, `signal(name)` |
| Video driver (`drivers/video/`) | board worker (`inputVoltageAtCycle`: the voltage at the board's video input), render worker (`drawFrame`), scope (`signalAt`, positions), encoder worker (`encode`) | every input read; every snapshot (screens, scope); every source frame (encoder) | `VideoStandardDriver` + `CompositeSignalModel` |
| Audio driver (`drivers/audio/`) | `runtime/audioWorklet.ts` (one chain per TV screen, its path's boards in order) | every audio block, on the boards' recorded audio controls (`BoardSnapshot.audio`) | `createProcessor()` → `AudioProcessor.step(from, to, duration, ends, bits, count, out)` |

The board worker records only what the drivers make of the CPU (output switches, audio control changes), never
pixels or samples: the screens, the scope and the sound are worked out from those timelines where they are shown.

## Firmware emulation

### Firmware, boards and the signal path

`lab/manifests.ts` finds every `firmware/*/firmware.json` and `hardware/*/board.json` at build time and loads the
flash / EEPROM images named in `firmware.json` (bundled as lazy chunks; there is no copy under `web/`).
`lab/labConfig.ts` resolves a firmware with the user's board choices:

- **Programs:** 1 to 5, one emulator each. `output` is a TV screen `tv1`..`tv5` (one per program, titled from
  `name`); `input` is `source`, `none` (a board that makes its own video, e.g. the Phasor), a TV screen (the
  program driving it) or another program's id. Every program gets its **chain**: the programs upstream of it,
  source side first (V41: encoder `[]`, decoder `[encoder]`; Phasor `[]`).
- **Board wiring** (`lab/wiring.ts`): a board always runs with its own `board.json` wiring – port bit → signal, the
  mux select lines and the signal on each channel, a `levelDac` channel's DAC bits and volts, the VCXO pull, the
  audio driver's controls. The firmware's `pins` only declare what it expects; the Firmware Loader panel checks them
  against the board (and the board's ports against the MCU profile). V41 firmware therefore runs unchanged on the
  V5 / V6; on the CV11 it drives that board's different wiring.
- **Signals:** every board pin and mux signal must be handled by the emulator (`lab/signals.ts`: crystal, VCXO
  pull), the board driver (`signals` of the driver: mux select lines, the Phasor's DAC bits), the board's video
  driver or its audio driver, or are buttons of its keymap driver. The drivers belong to the board (board.json `boardDriver` / `videoDriver` /
  `audioDriver` / `keymapDriver`): they model its circuits, so a firmware run on another board gets that board's drivers (e.g. V41
  firmware on a V5 / V6 plays through `spectralInversion-v6`). All boards of a firmware must share the video
  driver (one source feeds them).

### Board drivers

`src/drivers/board/boardDriver.ts` defines `BoardDriver`: the board's video circuitry between the MCU and the video
driver. `create(wiring, mcu)` gets the board wiring and what it may read of the MCU (port latches, timer output
waveforms) and returns the output at any instant as a board output code and level (`OUTPUT` in `boardOutput.ts`, the
board vocabulary the video driver reads; `outputTimeline.ts` holds the recorded timelines and their lookups); the
board runtime records it whenever a watched port (or the timers) change. Its optional `comparator` / `digitalInput`
make the board inputs from the voltage at the board's video input against the video standard's `levels` (sync slice,
black, peak white). `boardDrivers.ts` registers them by the board.json `boardDriver` name:

- `mux4051.ts` (`mux-4051`; V41, V5, V6, CV11): the select lines pick one of eight inputs: their board signal
  (`video`, `black`, ...; it maps the board.json mux input names to output codes), a board DC level for a `levelDac`
  input, or `open`. Board inputs: the sync slicer on the MCU comparator (V41, CV11), `syncLine` / `whiteLevel` LM393
  outputs (V5 / V6, white at 90 % of black → peak white); observed outputs `clamp`, `dataWindow`, `scartSwitch`,
  `vcxoLocked`.
- `dacPhasor.ts` (`dac-phasor`; Phasor): two 4-bit R-2R DACs on PORTD into diode-gated emitter followers, Timer1
  OC1A / OC1B picking one every two cycles: a `levelPair` (the two levels, the timer period and duty, where a
  period starts), or a DC level when both DACs agree. The gate edges lead the DAC steps by 3/8 of a cycle (read from
  captures of the real board: [hardware/phasor/README.md](../hardware/phasor/README.md)). A *generator*: its output
  never depends on a video input.
- `dacAvrNtsc.ts` (`dac-avr-ntsc`; AVR NTSC): a 4-bit R-2R luma ladder (330R) on PA0–PA3, four 74LS195 ring-counter
  outputs (3.58 MHz, 90° apart, shifting at the CPU clock from the cycle `ringLoad` went high) through 560R and a
  diode each, gated by PA4–PA7 (driven low: blocked; an input: through), and OC1A through 1K, summed into the TV's
  75R. The firmware switches pin directions (DDRA), so the driver watches the DDR writes (`watchedDdrs`) and reads
  each pin as driven high / low, pull-up or open; every OC1A edge is recorded (`edgePins`). The network (diodes as
  a diode equation) is solved once per state and cached. Its output is a `levelWave`: the four slot voltages, the
  4-cycle period and where it starts (a DC level when the ring is not shifting or no phase is on). A *generator*.
- `resistorSum.ts` (`resistor-sum`; AVR TV Game): the pins of its signals (`syncOut`, `videoOut`), each through
  its series resistor (board.json pin `ohms`), summed into the TV's 75R (a pin driven high 5 V, low 0 V, through
  25R; an input with its pull-up 5 V through 35K; an open input nothing). The output is a DC level on each port /
  DDR write. A board pin it handles without `ohms` is a warning. A *generator*.

A driver's `watchedPorts` / `watchedDdrs` are bit masks: a port or DDR write that leaves every watched bit as it was
is not recorded (the output is not even taken), and the board runtime records a plain output (code and level) only
when it changes. The AVR TV Game writes its pixels with the whole PORTD (only bit 7 is the picture): about one write
in ten makes an event.

### AVR boards

`emulator/avrBoard.ts` runs each program on an [avr8js](https://github.com/wokwi/avr8js) `CPU` with the timing
of its MCU profile (`emulator/mcu.ts`, keyed by firmware.json `mcu`: AT90S1200, ATmega88, ATmega16, ATmega168):

| Feature | Model |
|---|---|
| Flash | Profile size (AT90S1200: 512 words, ATmega88: 4096, ATmega16 / ATmega168: 8192); a HEX is programmed over erased flash (`0xFFFF`). |
| SRAM | Profile size (AT90S1200: none, ATmega88 / ATmega16 / ATmega168: 1K with the stack in it). |
| EEPROM | Profile size (64 / 512 bytes) via `EEAR` (`EEARH` on the ATmega88 / ATmega16 / ATmega168) / `EECR` / `EEDR`; a read stalls the CPU 4 cycles. |
| Timer0 | Counts at CK when its clock select = 1; overflow raises the overflow interrupt; in CTC mode (ATmega88 `TCCR0A` WGM = 2, ATmega16 `TCCR0` WGM01) it counts 0..`OCR0A` and raises the compare-match interrupt as it clears. A `TCNT0` write wins over the count of the writing instruction. |
| Timer1 | ATmega88 / ATmega16 / ATmega168: fast PWM modes 14 / 15 at CK give the OC1A / OC1B waveforms (period, high time, inversion, phase) from the registers (16-bit writes through TEMP); a `TCNT1` write sets the phase from the end of the store; an `ICR1` write keeps the count; OCR1A / OCR1B written while the PWM runs take effect at BOTTOM (double buffered). Normal mode (0) and CTC (4, TOP = OCR1A written at once, the count goes on) count too, with no pin outputs; a `TCCR1B` write switching between them keeps the count, and `TCNT1` reads give it (the AVR TV Game's jitter correction). Where the profile lists them (ATmega16, ATmega168), the compare-A / B and overflow interrupts are raised at their cycle (no overflow in CTC): the next Timer1 event (an enabled interrupt, a buffered value, an edge of a pin the board driver follows) is scheduled and handled once the CPU reaches it. No per-cycle work: board drivers read the waveform. |
| Timer2 | Only the OC2B pin as a sound source, where a board's audio driver reads that pin (profile `timer2`, ATmega88 / 168: AVGA PD3): CTC (WGM 2, TOP = OCR2A) with OC2B toggling at OCR2B (COM2B = 1) while DDRD makes it an output, prescaler 1 / 8 / 32 / 64 / 128 / 256 / 1024 from the CS bits; the toggles are recorded at their exact times as the audio control (periods under 64 cycles are not sound). PORT writes to that pin are not sound. No Timer2 interrupts, counter reads or other modes. |
| Interrupts | 4-cycle response (avr8js charges 2, 2 added); one more instruction runs after `SEI` / `RETI`. |
| Sleep | Where the profile has it (ATmega16 `MCUCR.SE`, ATmega168 `SMCR.SE`): `SLEEP` halts the CPU (idle) while the timers run on, in steps up to the next timer event; an interrupt wakes it 4 cycles later (then the 4-cycle response). |
| Hardware stack | AT90S1200: profile depth (3 return addresses); a 4th `RCALL` / interrupt drops the oldest (counted as overflow). |
| Watchdog | `WDTCR` / `WDTCSR` enable + prescaler, 15 / 16 ms base timeout; a timeout resets the core (counted). |
| Ports | Every port of the profile (AT90S1200: PORTB, PORTD; ATmega88 / ATmega168: PORTB, PORTC, PORTD; ATmega16: PORTA–PORTD); every write is counted. A write to a port (or, if the board driver says so, a DDR) the board driver watches records the board output (the board signal on the selected mux channel and its volts for `levelDac`, the Phasor's level pair, the AVR NTSC's level wave) and the time. |
| Comparator | `ACSR.ACO` = the video driver's comparator for the board signals on AIN0 / AIN1 (`syncComparatorPlus` / `Minus`: the sync slicer) on the composite at the board's video input, at the board's time. |
| Digital inputs | `PINx` bits of input pins whose board signal the video driver models (V5 / V6 `syncLine`, `whiteLevel`). |
| Buttons | `PINx` bits of the firmware's `keymap` ports: an input reads the button through the keymap driver (pressed or not, its pull-up = the PORTx bit); a pin made an output reads its latch. |
| Clock | Each board keeps its own time: crystal error plus a ±40 ppm VCXO pull if the board wires `vcxoPull`, and a start phase per program (the first two from `firmware/v41-encoder+decoder/sim/harness.py`), so a downstream board really has to lock to its input. |

All boards share one source time axis (the cable). Each step advances source time by exactly the requested
cycles and runs each running board until its own clock reaches it. A board replays the mux switches of every board
upstream of it up to its own time (plus one cycle of mux settling), so its comparator sees the source through those
stages. The app runs one board worker per program; `createLabRuntime` (`runtime/labRuntime.ts`) runs them all in
one thread (headless runs). Output history (`emulator/eventLog.ts`: typed columns, no per-event objects; a
Phasor frame has tens of thousands of switches) is kept for four frames; a snapshot takes every board at the end of
the same step. A generator board's snapshot timeline also carries its CPU clock (period and phase on the source
axis), `generator: true` and the frame position where the snapshot ends (the frame is a circular buffer); a board
downstream of a `levelPair` / `levelWave` output sees its mean level (the carrier is not passed on).

The default firmware is [firmware/v41-encoder+decoder](../firmware/v41-encoder+decoder/README.md) (V41 encoder +
decoder); the last one loaded is remembered. See the [firmware index](../firmware/README.md) and the
[hardware index](../hardware/README.md).

### Audio drivers

`src/drivers/audio/audioDriver.ts` defines `AudioDriver`: the board signals it reads (`controls`), the signals it
handles (validation) and `createProcessor()` → `step(from, to, duration, ends, bits, count, out)`: one step with
the input running linearly from `from` to `to` and the control changes at their exact times (segment `k` holds
`bits[k]` up to fraction `ends[k]` of the step); it writes the output at the end of the step and its mean. The
boards' processed path is mono and takes the left (mono) input, sent to both outputs; a direct path keeps each
channel. `audioDrivers.ts` registers
drivers by the board.json `audioDriver` name (`none` = no audio switching):

- `spectralInversion-cv11.ts` (driver `spectralInversion-cv11`; CV11, from its schematic): SOMN / SOMI close the normal / inverted (IC4B) copy into
  R39 and the hold capacitor C23 (τ = 18.5 µs); open switches hold it; VOL sets IC4A's gain (5.7 off, about 1.3
  on). Closing them on alternate half lines inverts the spectrum; the one (mono) input is the left channel.
- `spectralInversion-v6.ts` (driver `spectralInversion-v6`; V5 / V6, from the V6 schematic): SOM_INV selects the left (mono) input or its inverted
  (IC6A) copy into the R39 / C23 low-pass (one copy always connected, no hold); SOM_DIR sends that (mono, both
  outputs) or the direct SCART audio (stereo). The IC6B stage (gain 25 as drawn) is not modelled.
- `rcCharge.ts`: the RC charge both use, integrated exactly between control changes.
- `r2rDac-phasor.ts` (driver `r2rDac-phasor`; Phasor, AVR TV Game, AVGA): a *generator* (`generator: true`): the 6-bit PORTC DAC
  (`audioDac0`..`5` as six control bits, VCC · n / 64) through the 10 µF coupling capacitor (a 1.4 Hz high-pass
  into an assumed 10K input); it ignores its input, the DAC's full range is ±1. The AVR TV Game's added 5-bit
  ladder (PB1–PB5) is its upper five bits, `audioDac1`..`5`, with `audioDac0` not wired: VCC · n / 32. AVGA wires only PD3 (Timer2 OC2B, `audioDac5`, the MSB): a 0 / 2.5 V square wave.

Each board snapshot carries its audio driver's controls over the
frame (`BoardSnapshot.audio`, one
bit per control on the source time axis).

Playback (`lab/useLabAudio.ts`): once a board of the loaded firmware has an audio driver, the Source TV panel's `<video>` is
routed into a Web Audio graph (`createMediaElementSource`, once per player); a firmware whose board makes its own
sound (a generator driver) gets the graph without a player, its chains running from silence, and its screen is
the one heard by default. A generator's controls are the sound itself, so they are not looped frame by frame like
the other stages' switching: the worklet queues them as a stream in emulated time (board snapshots carry three
frames of audio controls, so the stream has no holes between snapshots) and plays it about three frames behind the
newest one. Generator audio always advances at the AudioContext's real-time rate: it preserves pitch even when the
emulator runs slowly. On underrun it holds the last DAC state until new emulated controls arrive; only when the
queue falls more than 8 frames behind does it drop its oldest controls, back to the 3-frame delay (never a rate
change). The Source TV gets a gain on the
player; every TV screen gets one AudioWorklet node (`runtime/audioWorklet.ts`, loaded with `?worker&url`)
that runs the source audio through each program on the screen's path, then a gain. Each snapshot sends every
stage its board's controls (`off` while the board does not run: silence; `through` for a board without audio
controls). A chain runs only while its screen is heard (with ☰ Sound on) or the scope shows audio; otherwise it
is told `active: false` (silence, no processing, no controls posted), so muted screens cost no CPU. The worklet lays the last frame's controls on the audio clock frame by frame, as the TV screens repeat
the last output timeline: context sample *n* is source cycle *n* · `cyclesPerSecond` / `sampleRate` (mod one
frame) in every stage, so an encoder's ±1 switching meets the decoder's at the same line phase. The processed
path takes the left channel (V5 / V6: SOM_CODIF = AIL+MONO; the CV11 has one audio input) and sends it to both
outputs; a direct path (V5 / V6 SOM_DIR low) keeps stereo. The chain runs 4 steps per context sample (5.2 µs at
48 kHz): inside a step each control change acts at its exact time (from the board's timeline, not rounded to a
sample), and the driver integrates its RC network analytically between changes; the stages pass their output on
at the step rate (linear in between), with no resampling. Then a 16 kHz 4th-order low-pass at the step rate and
the mean of each sample's steps (the sampling images around 31.25 kHz would fold into the audio band). Checked
headless with the CV11 pair: a 1 kHz tone comes
out of the encoder at 14.6 kHz only (the 1 kHz tone is gone) and out of the decoder at 1 kHz, −2.4 dB, flat
within 1 dB from 300 Hz to 10 kHz (the mirror image 26 dB below it at 1 kHz); about 3–4% of a core per encoder +
decoder path (32× oversampling cost 7%; rounding the switch times to 4× samples gave tones at 4.5 kHz ± f).

### Keymap drivers

A board's buttons are pressed through the lab's **virtual joystick**: the standard controls `up`, `down`, `left`,
`right`, `a`, `b`, `start`, `select` (`JOYSTICK_CONTROLS` in `src/drivers/keymap/keymapDriver.ts`, one bit each). The
keyboard plays them now; an on-screen touch joystick (planned) will press the same controls, so neither needs to know
the board.

- **Board** (board.json `keymapDriver`, default `none`): the driver (`KeymapDriver`) says which board signals are its
  buttons (`signal(name)`) and models how a pressed button reaches its pin (`pinLevel(pressed, pullUp)`).
  `keymapDrivers.ts` registers them: `buttonsToGnd.ts` (`buttons-to-gnd`; AVR TV Game): push-to-make buttons from
  the pins to GND, signals `button<Name>`: pressed reads 0, released reads the pull-up (the PORTx bit).
- **Firmware** (firmware.json `keymap`): its ports → controls (`"PC0": "left"`); `resolveLab` checks that each port is
  a button of the board's keymap driver. Default keys (`DEFAULT_KEYS`, as `KeyboardEvent.code`, the physical key
  whatever the layout): arrows, `KeyZ` (a), `KeyX` (b), `Enter` (start), `ShiftRight` (select); `keys` gives another
  (`"a": "Space"`). The Firmware Loader card and the MCU Emulator header list the keys.
- **Keyboard** (`lab/useJoystickKeys.ts`): while a loaded program has a keymap, the page's key presses of its keys (not
  in form fields or sliders, no Ctrl / Alt / Meta) are held as control bits and posted on each change (`controls`
  to the firmware worker, then to every board worker); mapped keys do not scroll the page, and every key is released
  when the page loses focus or the firmware changes.
- **Board runtime** (`avrBoard.ts`): `PINx` reads of the keymap ports go through `pinLevel` with the controls held at
  that moment (a pin made an output reads its latch).

## Signal model (composite drivers: PAL, NTSC)

A video driver implements `VideoStandardDriver` ([src/drivers/video/videoDriver.ts](src/drivers/video/videoDriver.ts)):
time base, raster, positions and `drawFrame` for every standard, plus `composite` (levels, line zones, `signalAt`,
`inputVoltageAtCycle`, `encode`) for composite ones – the scope and the boards' video inputs need it, so a driver
without it has no scope and no video-derived board inputs. The source's composite is a `SourceSignal`: `model` (the
signal model) or the encoder's `color` / `bw`; the boards get a `SourceInput` (the raster, or an encoded frame).
[src/drivers/video/videoDrivers.ts](src/drivers/video/videoDrivers.ts) registers them by the name a board.json gives in
`videoDriver`. Composite standards are data: every PAL number lives in
[src/drivers/video/pal/palStandard.ts](src/drivers/video/pal/palStandard.ts) (a `CompositeStandard`), and
`pal/palDriver.ts` is `createCompositeDriver(PAL)`. The composite machinery in `src/drivers/video/composite/` reads
only the standard:

| Module | Role |
|---|---|
| `compositeStandard.ts` | the `CompositeStandard` type, line ranges |
| `compositeTiming.ts` | source time axis, line zones, line classes, sync tips, what each point of the clean composite carries (`CLEAN` parts, `cleanPartAt`), the levels (sync slice) |
| `compositeRaster.ts` | raster rows of the picture lines, raw / TV screen rows |
| `compositeSignal.ts` | the composite of the source and through board stages: the clean composite (`cleanVoltage`, also used by the renderer) or the encoder's, scope (`signalAt`), board inputs (`inputVoltageAtCycle`), `encode` |
| `compositeEncoder.ts` | the standard's encoder (a studio encoder): the raster as the composite at 4 fsc |
| `syncSeparator.ts` | the TV screens' sync separator (real-TV `receiver` ranges) and the compliance check (the standard's tolerances) |
| `muxSync.ts`, `muxRenderer.ts` | TV screen of board chains on the source |
| `compositeReceiver.ts` | TV screen of chains with a generator board (a screen's exact **PAL** / **NTSC** receiver), and of every chain on the encoded source (Source TV on PAL; decoded from the voltage) |
| `modelReceiver.ts` | TV screen of chains with a generator board, digital (a screen's **Model**): from the output timelines |
| `chainSpans.ts`, `spanWindow.ts` | the model receiver's signal: a chain's spans of constant value (mean level, subcarrier component) and exact windows over them |
| `frameLock.ts`, `receiverCommon.ts` | shared by both receivers: fields, vertical hold and the line each screen row shows; burst gate, ACC and colour killer constants |
| `verticalHold.ts` | the TV's vertical oscillator (picture roll), shared by both screens |
| `compositeDriver.ts` | builds the driver from a standard |

`ntsc/ntscStandard.ts` is NTSC-M (SMPTE 170M) the same way, and `ntsc/ntscDriver.ts` is `createCompositeDriver(NTSC)`:
525 lines at 29.97 frames, its own source time base at 4 fsc (315 / 22 MHz, 14.318 MHz: 910 ticks a line, so a
line is exactly 910 encoder samples), 7.5 IRE set-up (black 0.339 V above a 0.286 V blanking), the burst at 180°
and no V switch or delay line, field syncs of 6 + 6 + 6 half-line pulses starting on line 4, 720×480 raster.
Its colour stays on the U / V axes with one bandwidth (1.3 MHz): NTSC's I / Q (turned 33°, Q at 0.5 MHz) give the
same hues; Q's narrower band is not modelled. Two things in the shared code are what made it work, both neutral
for PAL: the composite receiver clamps on the back porch (blanking) and adds the standard's set-up for picture
black, and counts picture lines from the line its field sync starts on (PAL 1, NTSC 4); its burst search window
ends where the picture starts (NTSC's back porch is shorter than the 5 µs window). The AVR NTSC board runs on it, and
the Source TV's **NTSC** encoder makes it from any source. AVGA uses a separate `VideoStandardDriver`: packed RGB is
sampled directly while horizontal and vertical timing are recovered from its sync outputs. The raster follows the
measured lines (the nearest standard height, the width from the line time: 384×288 for the PAL images, 640×480 for the
VGA tutorial) and the detected format is the screen's label (`ReceiverLock.format`). A VGA signal is rejected by the composite
TVs ("not a PAL or NTSC composite signal"), but a PAL- or NTSC-timed one (64 / 63.56 µs lines, within 3 %) is also a composite signal: its
luma (the RGBI levels, `avgaOutput.ts`; no colour subcarrier) can be chained to a PAL / NTSC board or the overlay, read in the scope
and seen on the screen's **Raw** view (`ReceiverLock.compositeView` shows the TV / Raw button only then). Its line is 64.04
µs, not 64.00, so the composite stage is retimed to the receiving standard's line and frame (`avgaRetimed`: the time axis scaled about the seam so the frame buffer's
unavoidable hole is not in the middle of the vertical sync) before a receiver lays its lines on a fixed grid. The monitor does
not count the extra half-line pulse of the second field as a picture line. The scope can add the R, G, B, sync and
vertical-sync pins as optional traces. `vga/vgaDriver.ts` remains a placeholder (named, not implemented):
VGA (RGB + H / V sync) needs a board output with several channels, its own renderer and scope channels.

| Item | Value (ITU-R BT.1700 Part B, 625 PAL: [docs/BT.1700 PAL Specification.pdf](../docs/BT.1700%20PAL%20Specification.pdf)) |
|---|---|
| Lines / frame rate | 625 lines, 25 frames (50 interlaced fields) per second, 64 µs per line |
| Levels (1 V p-p, no setup) | sync tip 0 V, blanking = black 0.3 V, peak white 1.0 V, burst ±150 mV |
| Horizontal timing (µs, ITU-R BT.1700 625 PAL) | front porch 1.5 (c: 1.2 +0.32), sync 4.7 ± 0.2, breezeway 0.9 (burst at 0H + 5.6 ± 0.1), burst 2.25 (10 ± 1 cycles), back porch 2.65, active video 52 (line blanking 12, 0H to picture 10.5); edges instant (norm: 200–300 ns) |
| Vertical | equalizing pulses 2.35 µs, broad pulses 27.3 µs (2.5 H each sequence); burst blanking per BT.1700 Fig. 8; VBI lines 6–22 |
| Raster | 720×576 over the 52 µs active line, fields 23–310 and 336–622 interlaced |
| Sync slice | midway between sync tip and blanking (0.15 V): the boards' sync slicers; the TV's sync separator (composite receiver) slices after a chroma trap (the luma notch), half the sync depth above the frame's sync tip and never below this level (a carrier on the sync, the AVR NTSC's burst, lifts the tip) |
| Receiver (real TV) | line syncs 3.5–6.5 µs, equalizing 1.5–3.5 µs, broad ≥ 20 µs, field syncs 310–315 lines apart, line syncs followed within 8 µs |
| Tolerances (warning sign only; each with its duration in `palStandard.ts`) | line sync 4.7 ± 0.2 µs, equalizing 2.35 ± 0.1 µs, broad 27.3 ± 0.1 µs; front porch 1.2–1.52 µs, burst 2.02–2.48 µs, active line 52–52.3 µs (medians of every 24th picture line: the mux model from the chain's switch codes, the composite receiver the burst only, from the subcarrier amplitude; a measured duration within its tolerance give or take the measurement's resolution (the receiver's sample period) is not reported); 5 + 5 + 5 equalizing / broad / equalizing pulses per field sync (from the sequences), interlaced 312.5-line fields |

Board output codes (`drivers/board/boardOutput.ts`; board.json `mux.inputs[].signal` names, mapped by `mux4051.ts`,
are the ids stored in output timelines; board level, shared by all video drivers).
The board wiring maps every channel to one, so the select port and codes are the board's business (X0–X7 are the
4051 inputs, not the SCART connector X1):

| Signal | V41 channel, code (PORTD & `0x38`) | Model |
|---|---|---|
| `video` | X0 `vn`, `0x00` | input passed through |
| `black` | X1 `pr`, `0x08` | black level |
| `invertedBurst` | X2 `bi`, `0x10` | inverting path (used on the burst: chroma decoded inverted) |
| `invertedVideo` | X4 `vi`, `0x20` | inverting path (black ↔ peak white mirror) |
| `sync` | X5 `sy`, `0x28` | sync tip |
| `levelDac` | – (V5 / V6 X3) | the board DC level its `dac` selects (0 / 0.33 / 0.71 / 1.04 V) |
| open channel | X3, X6, X7 | input passed through; not valid video |
| `levelPair` | – (board driver `dac-phasor`, not a board.json input) | two levels alternated by a timer (the timeline's `pair`: second level, period, duty, phase) |
| `levelWave` | – (board driver `dac-avr-ntsc`, not a board.json input) | a periodic step wave, one level per slot (the timeline's `wave`: up to 8 levels, slot count, period, phase) |

A screen's signal is the clean composite through the output stages of its chain, source side first (*Decoder*:
encoder, then decoder). Colour in the pictures is a visual model of how a TV decodes the inverting path: an odd
number of inverting stages on the picture inverts luma and chroma (a negative); on the line's burst it turns the
TV's colour reference half a turn, so chroma is decoded inverted (complementary hues, each channel 2·Y − channel);
both give normal hues on an inverted luma. A correctly decoded chain shows the source's colours unchanged. The signal
model does not carry the real 4.43 MHz subcarrier (it would alias on the canvases); the standard's encoder does.

**Encoder** (`drivers/video/composite/compositeEncoder.ts`, the Source TV's **PAL** / **NTSC**): a studio encoder after BT.1700
Part B, Table 1, sampled at 4 fsc (1135 samples a line, 17.734375 MHz; sample *n* of a frame at (*n* + ½) sample
periods):

| Stage | Model |
|---|---|
| Y' (item 8) | 0.299 R' + 0.587 G' + 0.114 B', resampled from the 720-pixel raster (13.85 MHz over the active line) by a Kaiser-windowed sinc: flat (±0.1 dB) to 6 MHz (`encoder.lumaMHz`; item 4 sets no studio limit, D / K transmit 6 MHz), 40 dB down from the raster's first image (7.85 MHz); 18 taps |
| U', V' (item 9) | 0.493 (B' − Y'), 0.877 (R' − Y'), each through a Gaussian low-pass, −3 dB at 1.3 MHz (`encoder.chromaMHz`), −28 dB at 4 MHz (item 10c: < 3 dB at 1.3 MHz, > 20 dB at 4 MHz), no ringing; 10 taps |
| C (item 10d) | U' sin ωt ± V' cos ωt, V' changing sign line by line (+ on odd lines, item 10f); on the 4 fsc grid one term is zero at each sample (U' on odd samples, V' on even ones) |
| Composite | black + (Y' + C) × 0.7 V, made apart as for S-Video and added (no luma notch: the receiver separates them); sync, blanking, equalizing / broad pulses from the standard's timing; burst 300 mV p-p at ±135° to U' (item 10e, `colour.burstPhaseDeg`) except on the burst-blanked lines |
| B&W | Y' only, no burst |

The frame's sync, blanking and burst are built once per colour mode; a frame fills only the picture lines, each sample
summing its taps in two chains (even and odd taps) side by side, the picture range folded into the weights. Direct
R'G'B' filtering (one kernel per channel) would take 3 × 18 multiply-adds a sample instead of 18 + 10. The scope's
`signalAt` works one sample out with the same function, so its samples equal the frame's (the regression test checks
it). Decoded by the composite receiver,
EBU bars come back exact and the picture is standard (no warning sign); a 4 MHz multiburst shows the cross-colour of
a notch decoder, as on a real PAL TV. Cost: about 50 ms a colour frame (33 ms B&W) on the development VM, once per
source frame in the page's encoder worker (the screens decode it, about 30 ms each).

**Composite receiver** (`drivers/video/composite/compositeReceiver.ts`, the exact receiver): a chain with a generator stage (a board that makes its whole
signal, e.g. the Phasor) on a screen set to **PAL** / **NTSC** is decoded from the voltage, as a colour TV does, instead. The frame is sampled at 4 ×
the subcarrier (1135 samples a line) on the board's clock (in the middle of its cycles); the shared sync separator
finds the line syncs and the field syncs (groups of broad pulses): a field sync half a line off the
line syncs is a second (interlaced) field, fields that all start on a line (the Phasor's 312-line fields) are shown
line-doubled. The snapshot is a circular buffer: the samples are taken in time order from the seam (the oldest
data) to the seam again (the newest), one per board clock cycle, so the 4-sample subcarrier grid runs unbroken
through the frame, and a field cut by the seam (at either end) is avoided. A board whose clock is not near 4 × fsc
(the AVR TV Game's 20 MHz) is sampled on the nominal grid fixed in the frame, the same for every snapshot (anchored
where each snapshot ended, the picture moved up to a sample sideways from one snapshot to the next). The board's
clock grid (`clock.origin`) is the one at the snapshot's end: a board worker answers a snapshot for an earlier
step than it has run to, and the grid of its own time, a frame wrap later, was a fraction of a cycle off (a frame
is no whole number of Phasor cycles): the colours were sampled off their cycles and the hues jumped from one
snapshot to the next. A level pair is sampled as the TV's video input passes it: its mean and its harmonics up to the
standard's video bandwidth (the Phasor's carrier: a sine at fsc), each divided by the sample hold's response at it,
so a pair carries its colour as the DAC steps around it do (the Phasor's burst is DAC steps). Point samples placed
the Phasor's gate edges (3/8 of a cycle off its clock) on the nearest sample, and samples averaged over their
period let the square wave's 3rd harmonic alias onto the subcarrier: either way the colours were off the model
receiver's. The sync
separator's tip is the minimum of the filtered samples only (the unfiltered ones at the buffer's ends could be a
carrier trough on the avr-ntsc's sync, which lowered the slice and moved every line start by two samples in some
snapshots). In the TV view the luma and chroma are
worked out only on the picture lines of the field(s) shown (half the frame for the Phasor's progressive fields); the
raw view decodes every line. Per line: clamp and burst vector over a burst gate of 7 cycles (28 samples) that
opens after the line sync's trailing edge, centred on the standard's burst, as a TV's burst gate does: the
Phasor's burst comes early and is 10 cycles long, so a fixed, longer window (the earlier 0H + 4.7 µs, 64
samples) read it 40 % too weak and ACC over-saturated the picture 1.75×. The clamp is the median of the gate's
seven one-period means: the Phasor's early burst ends inside the gate, and the part of a cycle left there moved
the plain mean by a few mV, line by line with the burst's phase (PAL's 283.75 cycles a line: black rows of 0 and 1
in a 4-line pattern); the model receiver clamps the same way. The clamp and the gate use only the back
porch samples within 0.25 V of the black level the line's sync tip implies (the V41 decoder puts 1.0 V and 0 V
pulses in the back porch of some lines: averaged in, they darkened every other line); a burst the gate misses (the
V41 decoder's syncs come 2.4 µs early) is searched for over 5 µs after the sync, when the frame has colour at the
gates or a probe of every 8th missed line finds one (a black and white frame skips the search: about 5 ms). Chroma is
demodulated, low-passed, delayed and interpolated in two passes per line. The encoded source repeats, so it
is decoded from 9.25 lines after a field sync, the first field's (in the vertical blanking: no sync group or picture
line is split by the buffer's ends; a picture past the end goes on at the start). After the first field, the frame's
own end, where a repeated frame's subcarrier jumps (NTSC half a cycle, PAL three quarters), falls after both pictures:
decoded from the second field's sync, one field's chroma inverted (the frame's mean burst is the reference). Luma has a fixed gain from the clamp (no
AGC on the sync depth: a TV's composite input does not rescale the picture). The frame's mean burst is the subcarrier
reference (−U), each line's burst gives its V switch, ACC scales chroma to the nominal burst. Luma is a
[½ 1 1 1 ½] / 4 notch (zeros at fsc and 2fsc), worked out once per frame and shared with the sync separator; chroma (composite − luma) is demodulated on the 4-sample grid,
averaged over one subcarrier period, low-passed to about 1 MHz like a TV's U / V (computed every other sample, a
[1 4 6 4 1] / 16 filter and linear interpolation: without it, luma edges showed as single-pixel rainbow fringes), and
the PAL delay line averages each line with the one before. The TV view
shows picture lines 23–310 of the fields from their field syncs and each line from its line sync; the raw view
shows the frame as recorded (B&W: the composite, colour: the decoded picture). About 20–30 ms to decode and draw a
Phasor frame on the development VM (cached for redraws of the same frame; a row showing the same line as the one
above, as with line-doubled progressive fields, is copied): the decode is a few passes over the frame's 709 000
samples (the board's waveform, the luma notch and the sync slicer, luma and chroma of the shown lines), then the
per-line chroma and about 9 ms for the pixels. The emulation itself (about 34 ms a Phasor frame, in its own
worker) is what limits the frame rate.

**Model receiver** (`drivers/video/composite/modelReceiver.ts`, a generator chain's screen on **Model**, the default):
the same TV worked out digitally from the boards' output timelines, with no sampling and only the filter a TV cannot
do without. It shares the sync separator, the frame lock (`frameLock.ts`: fields, vertical hold, the line each row
shows) and the burst / ACC / colour killer settings (`receiverCommon.ts`) with the exact receiver.

1. **Spans** (`chainSpans.ts`): the generator's output timeline, unwrapped from the seam as above, becomes runs of
   constant value, each with its mean level and its own subcarrier component (complex, on one time axis), then goes
   through every board stage after it (passed, mirrored or replaced, as `stageVoltage`). By output code (`spanOf`): a
   DC level (`levelDac`, the fixed 4051 inputs) has no component; a periodic output (`levelPair`, `levelWave`) has its
   mean and the Fourier component of its wave at the subcarrier when its period is a whole number of subcarrier
   periods. The subcarrier is the generator's own when its clock is a 4 × fsc one (within 0.1 %: the Phasor's
   crystal), else the standard's.
2. **Syncs** on the span levels, sliced as the exact receiver does, with a sync separator's integration: dips
   below the slice shorter than 1 µs are no pulses, rises shorter than 0.5 µs do not end one.
3. **Windows** (`spanWindow.ts`): prefix integrals of the spans (∫ level, ∫ level·e^(−jωt), ∫ component) give the
   exact mean and subcarrier component of any window in a few operations. Per line, over the 7-period burst gate: the
   back-porch clamp and the burst (reference, V switch, ACC, colour killer as the exact receiver; the burst length
   for the warning sign from one-period windows).
4. **Picture:** a frame with colour shows each pixel as the one-period window round it (luma its mean, U / V its
   component against the reference; with PAL's V switch the delay line averages each line's U / V with the line
   before's): a carrier made by switching DC levels faster than the subcarrier (the Phasor writes a DAC level every
   board cycle, 4 × fsc) and one recorded as a wave read alike. A frame without colour (no burst: the AVR TV Game)
   shows each pixel's span level, as sharp as the board's switches. Rows split at line syncs (raw view), and a
   line's windows are kept for the next line's delay line.

It is an ideal digital decoder: no cross-colour, dot crawl or filter ringing, the seam cleaner than sampled. About
6 ms a frame for the AVR TV Game (exact: 20–50 ms), 11–15 ms for the Phasor, Phasor → overlay and AVR NTSC (exact:
25–45 ms) on the development VM, decode included. **A new generator board** works with it when its board driver's
output codes have a case in `chainSpans.ts` `spanOf` (the existing ones cover DC levels, level pairs and level
waves); a new board stage code needs only its `stageVoltage`.

**Adding a standard:** a composite one (as NTSC was) is a `CompositeStandard` (`<name>/<name>Standard.ts`: timing,
levels, field sync, colour and receiver blocks; durations as `{ us, tolerance }`) and `createCompositeDriver(<standard>)`, registered in
`drivers/video/videoDrivers.ts` under the name a board.json uses; another kind of signal implements
`VideoStandardDriver`. The panels, scope, workers and board runtime only talk to the driver.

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
  (unless ☰ **Auto-load source** is off, or another link was loaded last in this browser: that one opens).
- `playlists`: M3U / M3U8 channel lists, fetched as they are; each `#EXTINF` becomes an entry under its
  `group-title`. Duplicate urls are kept once (config entries win). A missing file or playlist gives no entries.

### Source kinds

| Kind | Handling |
|---|---|
| Still image (`.png` `.jpg` `.gif` `.webp` `.bmp` `.svg`) | Drawn once into the raster ([sourceRaster.ts](src/source/sourceRaster.ts)) and repeated every frame. |
| Video link | Played by the Source TV panel's `<video>` (looped, with sound unless ☰ **Sound** is off) and sampled from it. If the browser blocks autoplay with sound (no click on the page yet), it plays muted until the first click or key press on the page, which turns the sound on; every new source tries with sound again. |
| HLS (`.m3u8`) | hls.js on MSE, with audio. If the audio cannot be decoded (fatal media error, e.g. AAC in VS Code's Electron), that stream restarts video only, with a fragment loader that hides the audio streams in each TS segment; native HLS only without MSE. |
| Local file | Converted with FFmpeg WASM: `scale` + `pad` to 720×576 (lanczos), `setsar` 64:45, 25 fps, H.264 ultrafast CRF 18, audio AAC 160 kbit/s (no audio where the browser cannot decode AAC). |

Remote media must allow **CORS**, otherwise its pixels cannot be read (a status message says so). Browsers cannot
send the `#EXTVLCOPT` headers some playlists need (origin, referrer, user agent) nor play ClearKey DRM.

### Test cards

[scripts/make-test-cards.mjs](scripts/make-test-cards.mjs) (Node, zlib only) renders the cards in
`public/media/test-cards/` with 3×3 supersampling: EBU 100/0/75/0 bars, Philips circle pattern (PM5544 style,
4:3), widescreen circle pattern (PM5644 style, anamorphic 16:9 and letterboxed), FuBK style, grey scale +
multiburst + PLUGE, crosshatch. Gratings use real frequencies for 720 pixels over 52 µs (0.8–4.8 MHz on the
Philips cards); circles are round for the display aspect. They are recreations of the patterns only (no logos,
photos or station names). `pal-test-card.png` is a separate image. NTSC cards (720×480, 4:3, 720 pixels over the
52.66 µs active line): SMPTE colour bars (EG 1: 75 % bars, reversed castellations, −I / white / +Q / black and the
PLUGE, whose −4 IRE stripe is black since R'G'B' cannot go below black) and an NTSC grey scale + multiburst (0.5,
1.5, 2, 3, 3.58, 4.2 MHz) + PLUGE. They work on PAL too (scaled to 576 lines).

## Code map

```text
web/
├─ index.html, vite.config.ts, tsconfig*.json, .oxlintrc.json
├─ server.ts                 Express server for dist/ (+ /healthz), used by the Docker image
├─ Dockerfile
├─ scripts/make-test-cards.mjs
├─ tests/                    regression.ts + regression.json (baseline), layers.mjs (layer rule), hooks.mjs (Node resolver)
├─ public/
│  ├─ config/sources.json    source presets and playlists
│  ├─ media/test-cards/      test card PNGs
│  └─ ffmpeg/                FFmpeg WASM core
└─ src/                     layers, lowest first: each folder imports only its own layer or lower ones
   │                         (core → drivers → emulator → runtime → lab / source → panels → app; tests/layers.mjs)
   ├─ main.tsx, index.css    entry: mounts app/App.tsx
   ├─ core/                  shared vocabulary, no dependencies
   │  ├─ math.ts             clamp, round (display)
   │  ├─ signals.ts          signal roles (SignalRole, SignalSupport) every driver family declares
   │  └─ ports.ts            AVR pin names → port and bit (parsePortPin)
   ├─ drivers/               the driver families: contract, registry by board.json name, implementations
   │  ├─ board/
   │  │  ├─ boardDriver.ts   board driver contract (MCU outputs → board video output; board inputs)
   │  │  ├─ boardWiring.ts   BoardWiring: a board's port bits ↔ signals, mux channels, DAC, VCXO, audio (plain data)
   │  │  ├─ boardOutput.ts   output codes, stage voltage, level pairs, the standard levels boards use
   │  │  ├─ outputTimeline.ts output timelines / chains and their lookups
   │  │  ├─ mux4051.ts       4051 boards: mux input names, select lines → output code / DC level, board inputs
   │  │  ├─ dacPhasor.ts     Phasor: PORTD nibble DACs alternated by Timer1 OC1A / OC1B
   │  │  ├─ dacAvga.ts       AVGA: RGBI resistor DAC and the sync pins as raw RGB output codes
   │  │  ├─ avgaOutput.ts    AVGA output vocabulary (code, luma of the RGBI levels, voltage as composite)
   │  │  ├─ dacAvrNtsc.ts    AVR NTSC: luma ladder, ring-counter colour phases gated by DDRA, OC1A sync (level waves)
   │  │  ├─ resistorSum.ts   AVR TV Game: pins through their series resistors (board.json ohms) into 75R
   │  │  └─ boardDrivers.ts  registry
   │  ├─ video/
   │  │  ├─ videoDriver.ts   video driver contract (+ view and sample types)
   │  │  ├─ videoDrivers.ts  registry (+ planned ones), the composite standards
   │  │  ├─ foreignSource.ts a source of another standard on a board's or screen's (resample, raster, scope index)
   │  │  ├─ composite/       composite TV machinery on a CompositeStandard (signal, encoder, sync separator, frame
   │  │  │                   lock, mux renderer, model and exact receivers)
   │  │  ├─ pal/             palStandard.ts (every PAL number), palDriver.ts
   │  │  ├─ ntsc/            ntscStandard.ts (every NTSC-M number), ntscDriver.ts
   │  │  ├─ avga/            avgaDriver.ts (RGB monitor, multiscan raster, format label, Raw view), avgaSync.ts (sync pulses,
   │  │  │                   PAL-compatibility, retiming for the composite view), avgaChannels.ts (R/G/B/sync scope traces)
   │  │  └─ vga/             placeholder (not implemented)
   │  ├─ audio/
   │  │  ├─ audioDriver.ts   audio driver contract
   │  │  ├─ spectralInversion-cv11.ts  CV11 audio: SOMN / SOMI sample and hold, VOL gain
   │  │  ├─ spectralInversion-v6.ts    V5 / V6 audio: SOM_INV selector + low-pass, SOM_DIR direct / processed
   │  │  ├─ r2rDac-phasor.ts Phasor and AVR TV Game sound: R-2R DAC through 10 µF (a generator)
   │  │  ├─ rcCharge.ts      exact RC charge between control changes
   │  │  ├─ audioStage.ts    messages / options shared by the worklet and the UI
   │  │  └─ audioDrivers.ts  registry
   │  └─ keymap/
   │     ├─ keymapDriver.ts  keymap driver contract, joystick controls, default keys, key labels
   │     ├─ buttonsToGnd.ts  push-to-make buttons to GND (AVR TV Game)
   │     └─ keymapDrivers.ts registry
   ├─ emulator/              the AVR board
   │  ├─ mcu.ts              MCU profiles (AT90S1200, ATmega88, ATmega16, ATmega168: sizes, I/O map, ports, timers, sleep, timing)
   │  ├─ avrBoard.ts         createBoard: AVR core + board driver + wiring + driver inputs, output history, snapshots
   │  ├─ eventLog.ts         output history in typed columns, frame timelines (with the output in force at the seam)
   │  ├─ ihex.ts             Intel HEX parse / write
   │  └─ eeprom.ts           EEPROM images: erased, from HEX, comparison
   ├─ runtime/               workers and their orchestration
   │  ├─ labRuntime.ts       every board in one thread (headless, tests), snapshot types
   │  ├─ labWorker.ts        firmware worker: real-time loop, signal path, snapshots
   │  ├─ boardWorker.ts      one board per worker
   │  ├─ renderWorker.ts     OffscreenCanvas renderer for one TV screen (or the Source TV with an encoder)
   │  ├─ encoderWorker.ts    the page's source encoder: one encode per source frame for the boards and every screen
   │  └─ audioWorklet.ts     AudioWorklet: a TV screen's audio through its path's drivers
   ├─ lab/                   the lab: manifests, resolving and checking a firmware, React hooks
   │  ├─ manifests.ts        firmware.json / board.json discovery (build time), firmware image loading
   │  ├─ labConfig.ts        firmware + board choices → programs (LabProgram, LabConfig), chains, wiring, drivers
   │  ├─ firmwareChain.ts    several firmware folders as one chain, the TV order (chainEntry, arrangeChain, resolveChain)
   │  ├─ boardChecks.ts      the Firmware Loader's checks: pins, signals, keymap (PinCheck, SignalCheck, Issue)
   │  ├─ wiring.ts           board.json → BoardWiring
   │  ├─ signals.ts          the signals the emulator handles itself
   │  ├─ firmwareStore.ts    the firmware chosen last, remembered in this browser (FirmwareStore)
   │  ├─ uiRate.ts           UI refresh rate: the standard's field / frame rate or a fixed one
   │  ├─ useLabRuntime.ts    hook: load firmware, drive the firmware worker, snapshots
   │  ├─ useSourceEncoder.ts hook: the page's source encoder (encoderWorker.ts) and its subscribers
   │  ├─ useJoystickKeys.ts  hook: the keyboard as the virtual joystick (keymap keys held → control bits)
   │  └─ useLabAudio.ts      hook: source audio through the audio drivers per TV screen (Web Audio graph)
   ├─ source/                the source media
   │  ├─ videoSource.ts      link parsing, HLS (hls.js), sources.json + M3U loading
   │  ├─ sourceRaster.ts     still image → raster pixels
   │  ├─ media.ts            FFmpeg WASM conversion
   │  └─ SourcePresetSelect.tsx memoized preset dropdown
   ├─ panels/
   │  ├─ panelChrome.ts      shared props of movable / closable panels
   │  ├─ PanelHeading.tsx    a page panel's heading (icon, name, description); PanelBar: every panel's header layout
   │  ├─ StatusToast.tsx     status messages: a card sliding up from the bottom, time bar, ×
   │  ├─ icons.tsx           the app's SVG icons (TV, chip, scope, document, info, run, play / pause, warning, sound, link,
   │  │                      source)
   │  ├─ VideoPanel.tsx      Source TV / TV screen panel
   │  ├─ sourceView.ts       the Source TV's signal toggles (Model / PAL / NTSC, Color / B&W) → SourceSignal
   │  ├─ ScopePanel.tsx      frame scope, range bar, readouts
   │  ├─ FirmwarePanel.tsx   firmware list, details, board choice, checks, load; flash images and EEPROMs
   │  ├─ FirmwareConfig.tsx  flash image card, EEPROM editor
   │  ├─ FirmwareEmulatorPanel.tsx
   │  ├─ FirmwareStatus.tsx  run controls, runtime metrics, CPU stats per program
   │  ├─ DocumentationPanel.tsx  documentation: repository Markdown files and pictures (lazy loaded)
   │  ├─ Markdown.tsx        Markdown renderer (React elements, link / image resolvers)
   │  ├─ markdownParse.ts    Markdown parser (GitHub-flavoured subset)
   │  └─ AboutPanel.tsx      about panel (credits roll) and the dancing logo
   └─ app/
      ├─ App.tsx, App.css    app shell: toolbar, video row, movable panels (state in the hooks below)
      ├─ useSourceMedia.ts   the source: presets, link, file conversion, player, frames sampled on the source raster, sound
      ├─ useAudible.ts       the panels heard, one at a time (per firmware), the click-to-enable-sound hint
      ├─ useSectionDrag.ts   page section order and dragging (drop slots)
      ├─ useTvDrag.ts        TV screens dragged to another place in the chain
      ├─ storage.ts          what the page remembers: ☰ settings, last source link, heard panels
      ├─ AppMenu.tsx         the ☰ menu
      ├─ SourceControls.tsx  the Source TV's Select source menu (Preset, URL, File)
      └─ pageLink.ts         the page link (#firmware=..., view=..., ...): read once, Copy link
```

## Development

- **Stack:** React 19, TypeScript (strict, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `noUnusedLocals`),
  Vite, oxlint, avr8js, hls.js, @ffmpeg/ffmpeg.
- **Checks:** `npx tsc -b`, `npm run lint` and `npm test` must pass. Component files export only components (React fast refresh);
  shared helpers live in plain `.ts` modules.
- **Layers** ([tests/layers.mjs](tests/layers.mjs), run first by `npm test`): the folders of `src/` are layers,
  `core` → `drivers` → `emulator` → `runtime` → `lab` / `source` → `panels` → `app`, and a module imports only its
  own layer or lower ones (see the [code map](#code-map)). What two layers share goes down to the lower one (the
  board wiring the lab compiles and the emulator runs is `drivers/board/boardWiring.ts`); what a lower layer needs
  from a higher one is passed in (`useLabRuntime` gets its `FirmwareStore` from the app, which knows about page
  links). A new folder must be given a layer there.
- **Regression test** ([tests/regression.ts](tests/regression.ts), Node ≥ 22.18, no browser): the repository's
  firmware chains (V41 and CV11 encoder + decoder, overlay, Phasor, Phasor + overlay, AVR NTSC on the NTSC driver, the
  AVR TV Game's menu with Down pressed on the virtual joystick) run headless on their
  board.json boards for a few frames; the boards' snapshots and everything the PAL driver makes of them (TV frames in
  every view, lock notes, scope samples, positions, board input voltages) are hashed and compared with
  `tests/regression.json`; so are the video drivers on their own, PAL and NTSC (`ntsc/` keys): line zones and
  positions, board inputs, the encoder's frames and scope samples, and the Source TV decoding them (a TV view without
  vertical hold fails the run; so does a frame decoded differently when it starts elsewhere), and each standard's
  encoder into the other's boards (`foreign/` keys: resampled frame, scope samples equal to it, the TV); and the
  Phasor demo's first colour scene (13 s in, `phasor-colour/` keys) on a snapshot at the board's time and one taken
  three quarter frames behind it, as the app's board workers answer: both must report the same colour clock grid
  (a fraction of a period off, the PAL receiver's hues flickered) and the exact and Model receivers must agree on the
  picture (mean difference under 3 per channel; 0.86 today). The colour block makes the run about 30 s. Refactors must keep it bit-exact; after a reviewed, intended change `npm run test:update`
  writes a new baseline (the failing run lists what changed). CI runs it after the build.
- **Performance rules:**
  - keep the CPU cores and per-pixel work out of the main thread;
  - pass typed arrays, transfer buffers where possible;
  - avoid per-pixel allocations in `drawFrame` and the scope (scratch samples, timelines resolved once per frame);
  - in `drawFrame` the mux codes of the stages are looked up only where one of them changes (the earliest next
    write of any stage), and a span with a fixed sync / black / board-level input is written as one constant
    colour without evaluating the composite; `shownChannel` uses integer rounding and also shows the B&W picture
    (the luminance, without the voltage round trip: raw B&W ~9 ms instead of ~15 ms a frame); the clean composite
    outside the picture comes from rows cached per line pattern (`cleanRow`); other spans just mirror the voltage once per
    inverting stage; the pixels go through an `Int32Array` view (the packed words are int32). Same pixels, frames
    ~45–70 % faster (about 12–18 ms instead of 35–45 ms per 720×576 frame, headless);
  - in TV view a line with a lost H sync is shifted: it reads a window of a full-line column table built once per
    view (`lineColumns` / `shiftedRow`, shift rounded to one column, < 0.1 µs) instead of recomputing its columns
    (two `sin` per column) every frame. With the V41 encoder v2 (blocks of lines with an early sync) nearly every
    picture line of the Encoder screen is shifted or recapturing, and per-row recomputation took ~30 of ~60 ms per
    frame. The flywheel recapture also snaps the offset to 0 below 0.005 µs so recovered lines use the unshifted
    table (the CV11 decoded screen drew a frame in ~60 ms instead of ~40 ms before that);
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
  threshold, inversion and burst phase against real hardware before trusting it. The Phasor DACs use assumed
  Vbe / diode drops and no base current; its colours were only compared with a video capture.
- A board fed by a generator board sees its mean level: the colour carrier is not passed downstream (the Phasor or
  AVR NTSC into the overlay: the overlay's comparator sees the DC level of each switch).
- Boards of several standards in one chain: each runs on its own standard's time base; the lab's standard (the
  source-side board's) is the shared time axis, the scope's and the Source TV's signal model. A board's switches
  reach the boards downstream converted by time, and each screen draws its chain from the other boards' timelines
  on its own standard's axis (`BoardSnapshot.views`: the board's last frame of history cut to that standard's frame
  length). The receivers stay single-standard: a PAL TV shows an NTSC signal rolling, without colour.
- Chroma of the source chains is visual only: the signal model (**Model**) has the real burst (the encoder's, at the
  standard's subcarrier) but no chroma on the picture; with an encoder on, the studio encoder's real subcarrier is decoded.
- A source of another standard than the boards' restarts its frame with each of theirs (their frame of samples is
  resampled from one encoded frame): continuous in a real cable. The receivers are single-standard (a PAL TV does
  not lock to NTSC; no multi-standard sets).
  Boards that generate their own composite (the Phasor) are decoded from their real subcarrier (the exact receiver)
  or from their outputs' spans (the model receiver, an ideal digital decoder).
- NTSC colour uses U / V with one bandwidth instead of I / Q (Q's 0.5 MHz is not modelled).
- One 625-line frame models fields 1 and 2; the 4-field burst blanking cycle is not repeated.
- On slow machines the firmware runs below real time (see dropped CPU cycles); playback of heavy HD streams competes
  for the same CPU.
- Browsers hide frames of background tabs: the scope and sampling pause while the tab is not visible.
- **Computer requirements:** full PAL, AVR and canvas work is CPU-intensive. Use a modern 8-core-or-better
  desktop/laptop, preferably 16 GB RAM, on AC power and in a modern Chromium-based browser with hardware acceleration
  enabled and Web Workers / OffscreenCanvas available. A real-world Intel Core i5-9600K (6 cores / 6 threads) is not
  enough to run the Phasor at full 25 fps with the system used for testing; it reports dropped CPU cycles. Close
  hidden panels and lower the UI refresh rate if needed, but the UI FPS setting does not change CPU-frame
  requirements.
