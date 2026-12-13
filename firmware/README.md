# Firmware

Firmware for the boards in [`hardware/`](../hardware/README.md) (AVR + 4051 analog multiplexer, the Phasor's
DACs, the AVR NTSC's or the AVR TV Game's resistor network, or the AVGA RGBI DAC). One folder per
firmware, each with its `README.md` (the only document for that firmware), a `firmware.json` manifest, its
sources and tools when it has them, and its built HEX files. The lab loads every `firmware.json` at build time and
runs any of them when its MCU model and its boards' drivers are
[supported](../web/README.md#supported-configurations); a new firmware folder needs no code change.

| Folder | Board | Firmware |
|---|---|---|
| [`v41-encoder+decoder/`](v41-encoder+decoder/README.md) | V41 | The original descrambler (decoder) for TV Cabo's scrambled channels and a new compatible encoder (v2: with the original signal's blocks of lines whose sync comes 2.4 µs early), with an optional shared key: how they work, build, keys, bring-up, tests. The browser lab runs these two. |
| [`overlay/`](overlay/README.md) | V41 | Text overlay (written for the lab, no cable operator): locks to a PAL signal and writes a text from the EEPROM at the bottom left of the picture. |
| [`cv11-encoder+decoder/`](cv11-encoder+decoder/README.md) | CV11 | The CV11 board's original decoder for Cabovisão's scrambled channels (its HEX image, with a source reconstructed from it that assembles to the same image) and a new compatible encoder: the coded signal (inverted picture lines, a second group of broad pulses, equalizing pulses removed, the lines the decoder blanks whited out, audio spectral inversion), what the decoder uses, build, tests. |
| [`phasor/`](phasor/README.md) | Phasor | Linus Åkesson's demo (Breakpoint 2010): an ATmega88 at 17.73447 MHz makes a colour PAL picture and music with no video input. The author's original images, sources and schematic, kept as released; how it works; the EEPROM converter. |
| [`avr-ntsc/`](avr-ntsc/README.md) | AVR NTSC | Sagar G V's ntsc-avr (2014): an ATmega16 at 14.31818 MHz and a 74LS195 ring counter draw a colour NTSC palette with no video input. The author's image (avr-gcc), source, schematic, figures and photos, kept as released; how it works. |
| [`avr-tv-game/`](avr-tv-game/README.md) | AVR TV Game | Ben Ryves's Tetris and Snake (2009): an ATmega168 at 20 MHz draws a monochrome PAL text screen with two resistors, with no video input, and reads a six-button joypad (`keymap`: played from the keyboard in the lab). The author's image (avr-gcc), sources and circuit, kept as released; how it works, the controls. Tetris with music (`src-tetris-music/`): a copy with a Game Boy style four-voice sound engine on the board's added 5-bit DAC, Korobeiniki, Bach's Menuet BWV 814 and an original tune, sound effects, PAL sync timing; its build tool. |
| [`avga/`](avga/README.md) | AVGA RGB | Three supplied ATmega168 images on the same board: AVGA 0.22 VGA tutorial, PAL Pacman and PAL SuperMario (Timer2 sound); dynamic RGB monitor and inferred virtual controls. |

Each folder has a `firmware.json` manifest ([schema](firmware.schema.json)): the firmware name and description
and, per program (`firmware`, one AVR emulator each), the name shown in the UI, the board it runs on (`board`, the
id of a [board definition](../hardware/README.md), `hardware/<board>/board.json`, which fixes pin descriptions and
the 4051 inputs), the MCU model
(any 8-bit AVR, as in the source's `.device`; sizes and timing come from the emulator's profile for that model)
and clock (the video, audio and keymap drivers belong to the board: its `board.json` names them), the ports the program uses mapped to the board's signal names (`"PB4": "clamp"`), the ports its buttons are on mapped to
the lab's virtual joystick controls (`keymap`, e.g. `"PC0": "left"`; `keys` changes a control's key), the assembler
source (omitted when the firmware is only a HEX image), the flash HEX, the EEPROM HEX (or `null` = erased) and
where its video input comes from and where its output goes (`input` / `output`: a screen of the web UI –
`source` = the Source TV picture, `tv1`, `tv2` – or another program's id, e.g. the decoder's input is
`encoder`, or `none` for a board that makes its own video; `outputName` names the TV screen it targets, e.g.
Encoded). Paths are relative to the folder. V41
firmware also runs on the V5 and V6 boards, which keep the V41 port functions.

## Build

Each folder with sources has a `tools/build.py` that assembles every program in its `firmware.json` with
[avra](https://github.com/Ro5bert/avra) and writes the flash image (`hex`) and the full EEPROM image
(`eeprom`, erased bytes `FF`), both Intel HEX with LF line ends; assembler by-products stay in a temporary
folder. Build all firmware from the repository root:

```
python3 firmware/v41-encoder+decoder/tools/build.py
python3 firmware/overlay/tools/build.py
python3 firmware/cv11-encoder+decoder/tools/build.py
python3 firmware/phasor/tools/build.py
```

`avra` must be on the PATH (`apt install avra`), or set `AVRA=/path/to/avra`. The encoder + decoder build
regenerates `encoder-v2.asm` from `encoder.tpl` first. The Phasor is not assembled here (avr-gcc sources): its tool
only checks the original flash image and converts the original raw EEPROM image to Intel HEX. The AVR NTSC has no
tool: its image is the author's avr-gcc build (its own `Makefile`), run as released; nor has the AVR TV Game's
original (the author's avr-gcc image, released with no makefile). Its Tetris with music is built with avr-gcc:
`python3 firmware/avr-tv-game/src-tetris-music/tools/build.py` (`--write` to replace its image; needs `gcc-avr`,
`avr-libc`). The browser lab loads the `hex` / `eeprom` files named in each
`firmware.json` (bundled at build time), so a rebuilt image needs no copy; rebuild the lab to pick it up.
