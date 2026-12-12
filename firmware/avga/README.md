# AVGA demos and games

Firmware for the AVGA one-chip game console described in "Игровая видеоконсоль на AVR AVGA"
([cxem.net/mc/mc87.php](https://cxem.net/mc/mc87.php)), with the files that page distributes: the AVGA 0.22 driver
library and tutorial (`AVGA/AVGA_release_022`, Jaromir Dvorak, GPL 3), its API reference
(`AVGA/AVGA_0_2_API_pre.pdf`), the v0.1 demo project (`AVGA/v01_demo.zip`), the through-hole m168 board files
(`m168/`), Slime2k's SMD "AVRmario" board with the SuperMario alpha (`SuperMario/`), and Albert Seward's Pacman
(`Pacman/`). The board is described in [`hardware/avga`](../../hardware/avga/README.md).

The AVGA driver splits the work between `video.c` (Timer1 fast PWM sync generator, the signal pattern a table in
flash: PAL, VGA1, VGA2, SVGA), `driver.S` (the 4-bit pixel stream, one pixel every 5 cycles, 8-pixel blocks with
horizontal scrolling) and `sound.c` (a Timer2 CTC sequencer), with the `window`, `overlay` and `background`
utilities. Its default mode is PAL 192x144 at 19.6608 MHz, each line doubled; the article lists it as tested on the
ATmega16, ATmega88, ATmega168, ATmega128 (overclocked to 19.6608 MHz) and ATmega644.

This folder keeps supplied ATmega168 HEX images and runs each on the schematic-based AVGA RGBI board. The AVGA 0.22
tutorial (`AVGA_release_022`, `main.c`: `video_init(VGA2)`, built with `F_CPU=25000000`) is VGA 640x480@60 Hz at
25 MHz, with separate horizontal (PB2) and vertical (PB1) sync. Pacman and SuperMario are PAL RGB + composite sync at
19.6608 MHz (the AVGA crystal): their Timer1 line period (`ICR1` + 1) is 1259 cycles, 64 µs only at that clock.
`Pacman/pacman.hex` is not the 16 MHz `pacman-1.0/pacman-atmega168.hex` build: run at 16 MHz its lines were 79 µs
and no monitor locked to it. `AVGA/AVGA_demo.hex` is byte-identical to the SuperMario image and is not registered
separately. The AVGA monitor is a generic RGB CRT receiver: it recovers sync from
the board output rather than imposing PAL timing on every image. It is not a PAL composite TV, and these RGB streams
are not fed to the Source TV or to composite-TV screens.

No build tool is supplied for these images. The HEX files are kept as received. The Mario HEX is
`SuperMario/AVR_Mario/bin/AVGA_demo.hex`; the path `SuperMario/AVR_Mario` is its source folder, not a HEX file.

Pacman controls: arrows move, right Shift inserts a coin, Enter starts. SuperMario controls: arrows move, Z fires,
right Shift starts.

In the emulator the tutorial shows its alignment screen (four corner crosses, "Please, adjust XPOS, YPOS to fit!").
SuperMario shows a red, then black intro for about 1.5 s, then its title screen
("PRESS ANY KEY TO START"). Pacman, with erased EEPROM, prints `EEPROM FAIL` on its first boot (it then writes its
magic word and resets the high scores, `pacman/misc.c`) and waits for any key. The buttons are PC0–PC5 to GND (the article's board has six, from an old AT
keyboard); each program's assignment comes from its source (`SuperMario/AVR_Mario/input.h`,
`Pacman/pacman-1.0/pacman/misc.h`). Every image also plays sound on PD3 (OC2B), which the board definition does not
model.

**Pacman 2 is registered but incompatible with this AVGA board.** Its target is inferred as ATmega16 from its I/O
behavior: it drives the pixels on PORTA, PD4 (OC1B sync) and PD7 (OC2 sound), as the ATmega16 "AVRmario" board of
`SuperMario/config_hw.h` does, not this board's PD4–PD7 RGBI DAC and PB2 sync. It
therefore has no usable sync or picture on this board. Its PC0–PC5 inputs are mapped to the same virtual buttons as
Pacman, based on the input-port behavior; it is not presented as a working AVGA program.

## Manifest

| Program | Board | MCU / clock | Video | Image |
|---|---|---|---|---|
| Tutorial | `avga` | ATmega168 / 25 MHz | VGA 640x480@60 Hz, RGB + H / V sync | `AVGA/AVGA_release_022/bin/tutorial.hex` |
| Pacman | `avga` | ATmega168 / 19.6608 MHz | PAL, RGB + sync | `Pacman/pacman.hex` |
| Pacman 2 (incompatible) | `avga` | ATmega16 / 16 MHz | Undetermined; incompatible pinout; PC0–PC5 mapped like Pacman | `Pacman/pacman2.hex` |
| SuperMario | `avga` | ATmega168 / 19.6608 MHz | PAL, RGB + sync | `SuperMario/AVR_Mario/bin/AVGA_demo.hex` |

All four use `input: none`, each is assigned its own screen (`tv1`–`tv4`), and each has erased EEPROM (`eeprom: null`).
All three working images map `PB2` to `sync` and `PD4`–`PD7` to `rgbBlue`, `rgbGreen`, `rgbRed` and
`rgbIntensity`; the tutorial also maps `PB1` to `vsync` (VGA vertical sync; the PAL images make composite sync on PB2
alone). Pacman maps `PC0`–`PC5` to right, left, up, down, select (coin) and start. SuperMario maps them to select, A
(fire), left, up, down and right. The board names the buttons after SuperMario's `input.h` (PC0 `buttonSpare`, PC1
`buttonFire`, PC2 `buttonLeft`, PC3 `buttonUp`, PC4 `buttonDown`, PC5 `buttonRight`); each keymap follows its own
program's source, so Pacman's Right control presses PC0 (`buttonSpare`). Pacman 2 maps PC0–PC5 to these buttons and to the
same controls as Pacman; its video output remains incompatible with the AVGA schematic.
