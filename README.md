# Analog Video Lab + Encoder/Decoder


**The app is a CVBS Emulator · Oscilloscope · AVR Emulator · AV Processor.** It combines PAL/CVBS source and receiver views, a four-channel frame oscilloscope, cycle-stepping AVR emulation, and simulated board video / audio processors in one browser laboratory.

**Try it online:** <https://chaveiro.github.io/Analog-Video-Lab/> (no install needed). Add `#firmware=<folder>` to
open a firmware and start it at once, e.g. <https://chaveiro.github.io/Analog-Video-Lab/#firmware=phasor>, and
`&open=all` (or `firmware`, `emulator`, `scope`, `source`, `documentation`, `about`) to show those panels too.
**☰ Copy link** copies a link that reopens the lab exactly as it is set up (firmware chain, boards, TV order,
panels, source, views); TV screens can be dragged into a new chain order.

![Analog Video Lab: Source TV, encoded and decoded PAL pictures, firmware emulator and full-frame scope](docs/img/analog-video-lab.png)

## Analog Video Lab

The lab is a web application (`web/`), a video laboratory for analog video (CVBS): it generates a simulated analog
video signal from any source and applies it, in real time, to Atmel / Microchip microcontroller emulators running
**real firmware** (Intel HEX) on simulated electronic boards, while it processes their video signal like a real
analog TV. TV signals can be chained from one emulated device to the next, for a real analog encoder → decoder
experience. What runs is read from the repository: each
`firmware/<folder>/firmware.json` lists up to five programs (one emulator each), the board each runs on
(`hardware/<board>/board.json`), its video input and the TV screen it drives. The lab itself has no code for any
particular board or firmware: any manifest runs as long as its MCU, board driver, video driver, audio driver and keymap
driver are
supported ([supported configurations](web/README.md#supported-configurations)), so a new board or firmware folder
appears in the lab with no code change:

- **Source TV** picture and **one TV screen per program** (e.g. *Encoded* / *Decoded* for the V41 encoder + decoder),
  titled from `outputName`. The TV pictures are rebuilt only from the firmware's output (its mux switching, or the
  DAC levels of a board that makes its own signal, such as the Phasor, decoded like a colour TV), never from the
  source picture. Each panel can show the TV picture or the raw signal (all 625 lines), in colour or B&W, and can be
  shown full screen or closed; the toolbar's TV buttons (Source TV on the left, TV1, TV2, … on the right) show or hide them.
- **Source signal (Source TV button Model / PAL / NTSC):** **Model** (default) is the lab's fast signal model:
  sync and picture luminance straight from the source picture, nothing encoded or decoded, enough for the boards to
  lock and switch. **PAL** / **NTSC** run a real studio encoder and decode every TV screen as a colour TV does (real
  chroma, cross-colour, burst lock), at a much higher CPU cost
  ([details](web/README.md#video-panels)).
- **TV receiver (screen button Model / PAL or Model / NTSC):** a screen whose signal a board makes itself (Phasor,
  AVR NTSC, AVR TV Game, and the screens they feed) decodes it with the fast digital **Model** receiver by default
  (worked out from the boards' outputs: same syncs, lock and colours, no cross-colour, several times faster), or
  with the exact **PAL** / **NTSC** receiver that samples and filters the composite as a TV does
  ([details](web/README.md#video-panels)).
- **Sources:** video links, live HLS (`.m3u8`) streams, M3U playlists, test cards still images, local video files (converted in the browser with FFmpeg WASM),
  http(s). Presets come from
  `web/public/config/sources.json`; the first entry is the default picture.
- **Test cards:** 4:3 and 16:9 recreations of classic patterns (EBU bars, Philips PM5544 / PM5644 widescreen,
  FuBK, grey scale + multiburst + PLUGE, crosshatch), with gratings at their real frequencies. Regenerate them
  with `npm run test-cards`.
- **Scope:** one continuous trace of the whole frame (625 lines × 64 µs ≈ 40 ms) for the source signal (Source TV) and
  every TV screen, with line zones shaded. Zoom from the full frame down to a single line (mouse wheel or
  pinch, double-click or double-tap a line, or the two-knob range bar); the readout gives time, line, position in the line, zone and
  voltages. With a firmware that handles audio, **Show audio** adds each trace's audio under the video.
- **Firmware Loader:** pick any firmware folder, see its programs, change the board each runs on, check every firmware
  pin against the board (and every board signal against the emulator and drivers), load it, or chain it after the
  loaded one (its source input fed by the last TV screen: source → TV1 → TV2 → …; boards of different standards
  may be chained, each on its own, e.g. the AVR NTSC board into a PAL board); replace flash images
  and edit EEPROMs (bytes or Intel HEX) applied to the running AVRs.
- **MCU Emulator:** run (▶) / pause (⏸) each program, reset all, runtime metrics (firmware frame rate, dropped frames and
  cycles, mux switches), UI refresh rate, CPU state per program (MCU, clock, board, PC, registers, SREG, ports
  named by the board, mux input, Timer0, hardware stack).
- **TV receiver model:** the TV view checks the sync pulses against PAL; a non-standard field sync makes the
  picture roll (and, after 10 s, shows NO SIGNAL), a non-standard line sync shifts lines sideways.
- **Audio:** with a firmware that scrambles audio (CV11), the source's sound follows the video through every
  board's audio driver: each panel has an Audio / Muted button, so you can hear the source (Source TV), the scrambled
  (spectrum-inverted) and the descrambled sound. A board that makes its own sound (the Phasor's music) plays it
  with no source. Browsers keep the sound off until the page is clicked: a pulsing **Click to enable sound** button
  left of ☰ shows it.
- **Layout:** panels start as Firmware Loader, MCU Emulator, the TV row, Scope; drag a panel header to move it (dashed
  lines mark where it can go). Each TV is at most as tall as the window.
- **Documentation and About** (☰ menu): this README, the lab, firmware and hardware notes of the repository,
  readable in the app in a chapter tree; About shows the credits (also opened by clicking the top-left logo).
- The board output stage, the video standard, the audio path and the buttons are replaceable drivers
  (`web/src/drivers/board/`, `web/src/drivers/video/` with `pal/palStandard.ts`, `web/src/drivers/audio/`,
  `web/src/drivers/keymap/`), named by each board
  (`board.json`: board `mux-4051`, `dac-phasor`, `dac-avr-ntsc`, `dac-avga` or `resistor-sum`; video `pal`, `ntsc` on the AVR NTSC board, or `avga` RGB monitor; audio `spectralInversion-cv11` on the CV11,
  `spectralInversion-v6` on the V5 / V6, `r2rDac-phasor` on the Phasor, the AVR TV Game and AVGA; keymap `buttons-to-gnd` on the AVR TV Game,
  whose buttons the keyboard plays as a virtual joystick), and the MCU models are profiles
  (AT90S1200, ATmega88, ATmega16, ATmega168), so another standard (NTSC was added this way), another board or another AVR can be added without
  touching the panels or the firmware runtime.

Among other AVR emulated firmwares it preserves the firmware of the **V41** and **CV11** cable tv descrambler and new compatible encoders.

Open the online version at <https://chaveiro.github.io/Analog-Video-Lab/>, or run it locally:

```
cd web
npm install
npm run dev          # http://localhost:5173
```

Or run it with Docker, on any computer, from the published image (no build needed):

```
docker run -d --name analog-video-lab -p 8080:8080 --restart unless-stopped ghcr.io/chaveiro/analog-video-lab:latest
```

Then open `http://localhost:8080`. To build the image locally instead, from the repository root:

```
docker compose -f deployment/docker-compose.yml up -d --build      # http://localhost:8080
```

Stop it with `docker compose -f deployment/docker-compose.yml down`. More options (port, image name,
plain `docker run` scripts, publishing the image): see [deployment/README.md](deployment/README.md).



### Purpose of this repository

This repository is a **technical and historical preservation** of the design. It contains the decoder firmware with its original comments, a new encoder that lets the same hardware produce a coded signal, an optional shared-key mode so that only paired boards decode each other, the schematic, protocol notes and an emulator with tests. It does not interact with any current available service as all have swiched to digital. Receiving paid services without a subscription is illegal in most jurisdictions, and this project does not support it.


## Files on this repo 

| | |
|---|---|
| `firmware/` | Firmware, one folder per firmware (V41 encoder + decoder, overlay, CV11, Phasor, AVR NTSC, AVR TV Game, AVGA demos and games), each with a README and a `firmware.json`: see [firmware/README.md](firmware/README.md). |
| `hardware/` | Boards, one folder per board (V41, V5, V6, CV11, Phasor, AVR NTSC, AVR TV Game, AVGA RGB), each with a README, its design files and a `board.json` for the hardware emulator: see [hardware/README.md](hardware/README.md). |
| `web/` | **Analog Video Lab** – browser app (React, TypeScript, avr8js) for PAL/NTSC composite and AVGA RGB monitor output. |
| `web/public/config/sources.json` | Lab source presets: test cards, links and M3U playlists. |
| `deployment/` | Docker image, compose file, run and publish scripts for the lab. |

## Firmware

The boards ([hardware/README.md](hardware/README.md)) can run several firmwares, one folder each under
`firmware/` – start at **[firmware/README.md](firmware/README.md)**:

* **[V41 encoder + decoder](firmware/v41-encoder+decoder/README.md)** – the original decoder and the new encoder,
  standard and keyed (paired boards) mode, build, keys, bring-up and tests. The keyed mode is pairing, not
  cryptography (see the [protocol notes](firmware/v41-encoder+decoder/PROTOCOL.md) §6). The encoder (v2) also
  sends the original signal's blocks of lines with the sync 2.4 µs early (protocol notes §3.1).
* **[overlay](firmware/overlay/README.md)** – a text overlay on a PAL picture.
* **[CV11 encoder + decoder](firmware/cv11-encoder+decoder/README.md)** – the CV11 board's original decoder
  (HEX image, with a commented source reconstructed from it) and a new compatible encoder: the coded signal, what
  the decoder uses, build and tests.
* **[Phasor](firmware/phasor/README.md)** – Linus Åkesson's demo (Breakpoint 2010): an ATmega88 that makes a
  colour PAL picture and music by itself, with no video input, on its own [board](hardware/phasor/README.md).
* **[AVR NTSC](firmware/avr-ntsc/README.md)** – Sagar G V's ntsc-avr (2014): an ATmega16 at 4 × the NTSC
  subcarrier and a 74LS195 ring counter draw a colour NTSC palette, on its own [board](hardware/avr-ntsc/README.md).
* **[AVR TV Game](firmware/avr-tv-game/README.md)** – Ben Ryves's Tetris and Snake (2009): an ATmega168 at 20 MHz
  draws a monochrome PAL text screen with two resistors, on its own [board](hardware/avr-tv-game/README.md); its
  joypad is played from the keyboard. Its *Tetris with music* version adds Game Boy style music and sound effects on
  a 5-bit DAC added to the board.
* **[AVGA demos and games](firmware/avga/README.md)** – the AVGA VGA tutorial, PAL Pacman and SuperMario (with Timer2
  sound) on one ATmega168 RGBI board; the RGB monitor detects the sync timing and its resolution, and PAL-timed images can also be
  seen and passed on as a luma-only composite signal.

## Status – read this

* Everything was validated **on the emulator** (AVR core + an analog
  model of the board). The Analog Video Lab uses the same kind of software model:
  its waveforms and pictures are emulated, not measured on hardware.
* Each firmware README lists its own status and what still needs a scope on a real board.

## License

See `LICENSE`.

## Computer requirements

The lab does not emulate only one AVR: it runs firmware cores, a PAL / NTSC timing / voltage model, board output stages and 720×576 / 720×480 receivers or generators, plus canvases and workers, in real time. A Phasor chain is the most demanding current setup because the ATmega88 and the colour PAL receiver run together with the DAC / sound work. Closing hidden panels and lower-demand screens reduces the CPU load; `MCU Emulator → Running status → Runtime` reports the achieved firmware frame rate and dropped cycles.

As a practical starting point, use a modern desktop or laptop with:

- **A recent 8-core or better x64 CPU** with high single-core / IPC performance; keep it on AC power and avoid battery power-saving modes. Hardware acceleration is useful for video decoding and canvas work, but the AVR / board workers are mostly CPU-bound.
- **At least 8 GB of RAM** (16 GB recommended for several browser panels, 720p/H.264 media and heavy chains).
- **A modern Chromium-based browser** (current Chrome or Edge), or another modern browser with Web Workers and OffscreenCanvas support.
- **Four or more available logical cores** for firmware / board workers, rendering and browser media work; a CPU with only a few slow cores is likely to drop frames.

It is work in progress to make every configuration run equally fast on all computers. The PAL path advances 400,000 source cycles (625 lines × 640 cycles) per 40 ms frame. An Intel Core i5-9600K (6 cores / 6 threads, 3.7 GHz base) is a real-world tested example that is **not enough to run the Phasor at full speed on this system**: its measured firmware frame rate falls below 25 fps, with dropped CPU cycles. This is not a GPU benchmark, but the emulation is still not a lightweight 720p video playback: more cores and higher per-core performance both help.
