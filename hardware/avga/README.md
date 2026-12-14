# AVGA RGB board

AVGA ("Игровая видеоконсоль на AVR AVGA", [cxem.net/mc/mc87.php](https://cxem.net/mc/mc87.php), after Jaromir
Dvorak's [avga.prometheus4.com](http://avga.prometheus4.com)) is a one-chip game console: an ATmega168-20P at
19.6608 MHz makes a 4-bit RGBI pixel stream on the high nibble of PORTD (one pixel every 5 CPU cycles) and the sync
from Timer1 in fast PWM mode (OC1B). A resistor DAC turns the nibble into R, G and B for an RGB monitor (SCART RGB,
VGA D-Sub) or an RGB-to-composite encoder (e.g. AD725). It is not PAL composite video. The lab's `dac-avga` board
driver models the RGBI resistor network and records both sync pins; the `avga` monitor recovers line and frame timing
from them, so PAL and VGA modes share the same board and screen.

The board data is read from the article and its files in [`firmware/avga/`](../../firmware/avga/README.md): the
schematic picture [`AVGA/avga.png`](../../firmware/avga/AVGA/avga.png) (the through-hole "m168" version; its EAGLE
files `m168/schematic.sch` / `layout.brd` are binary and were not read), `m168/config_hw.h` and the firmware sources;
nothing was measured.

## RGB and sync path

| Physical pin | Port | Signal | Circuit |
|---:|---|---|---|
| 5 | PD3 | `audioDac5` | Sound: Timer2 OC2B square wave (see below) |
| 6 | PD4 | `rgbBlue` | Blue bit: 2.2 kΩ to the B node |
| 11 | PD5 | `rgbGreen` | Green bit: 2.2 kΩ to the G node |
| 12 | PD6 | `rgbRed` | Red bit: 2.2 kΩ to the R node |
| 13 | PD7 | `rgbIntensity` | Intensity bit: one line into three 3.3 kΩ resistors, one to each of the R, G, B nodes |
| 16 | PB2 | `sync` | Net SYNC: Timer1 OC1B through the R11 1 kΩ / R12 1 kΩ divider to SCART pin 20; composite sync (PAL) or horizontal sync (VGA) |
| 15 | PB1 | `vsync` | Separate vertical sync of the VGA modes (`VIDEO_VSYNC_PIN` 1 in the AVGA 0.22 `config_hw.h`); not drawn on the m168 schematic, which only carries composite sync |

Each RGB node has a 1 kΩ pull-down (R8–R10). The pin order was read from the junction dots in the schematic (PD4 joins
the B column, PD5 G, PD6 R; PD7 runs past them to the 3.3 kΩ bus) and checked against the AVGA 0.22 tutorial's
palette bar (blue, green, cyan, red, magenta, brown, grey, then the bright set: the standard 16-colour EGA / VGA
palette the article shows).

The article's DAC has three resistor sets: colour bits (R1–R3), intensity (R4–R6) and load (R7–R9), with R1:R4 setting
the contrast. It gives 470R / 680R / 100R for 75 Ω inputs (CRT VGA monitor, SCART TV) and 2k2 / 3k3 / 1k for a
high-impedance input (Sony PSOne TFT screen); the schematic shows the second set. The monitor model treats the three
colour bits and the shared intensity bit as a 4-bit RGBI palette and normalizes the network's voltages to its full
scale, so either set gives the same picture. The monitor takes the faster pulse train as line sync, then a separate
vertical pulse or the broad pulses of composite sync as the field marker. Lines and fields of any rate are sampled
on their recovered timing; the screen reports loss of vertical sync when it finds no field marker. Like a multiscan
monitor, it sizes its picture from the measured active lines, snapped to the nearest common mode: 320x200, 320x240,
384x288 (PAL-timed fields), 640x350, 640x400, 640x480 (VGA) or 768x576. The screen stretches it to its 4:3 shape.

## Inputs, sound and clock

| Physical pin | Port | Signal | Notes |
|---:|---|---|---|
| 23 | PC0 | `buttonSpare` | Sixth button; SuperMario's `input.h` gives it no function |
| 24 | PC1 | `buttonFire` | Fire (`KEY_FIRE`) |
| 25 | PC2 | `buttonLeft` | Left (`KEY_LEFT`) |
| 26 | PC3 | `buttonUp` | Up (`KEY_UP`, jump in SuperMario) |
| 27 | PC4 | `buttonDown` | Down (`KEY_DOWN`) |
| 28 | PC5 | `buttonRight` | Right (`KEY_RIGHT`) |
| 9 | XTAL1 | `crystalIn` | 19.6608 MHz crystal (the AVGA clock); a firmware may set another (`clockHz`) |
| 10 | XTAL2 | `crystalOut` | Crystal output |

The six buttons go to GND with the port pull-ups on (`buttons-to-gnd`). The article's through-hole board has six,
taken from an old AT keyboard, but the schematic picture does not draw them; their names follow the AVGA author's own
game, SuperMario (`firmware/avga/SuperMario/AVR_Mario/input.h`: keyboard on PORTC, all bits pulled up). Other firmware
reads the same pins its own way: Pacman's PC0–PC5 are right, left, up, down, coin and start (`pacman/misc.h`). Each
program's `keymap` in `firmware.json` follows its own source.

Sound is a square wave from Timer2 OC2B (PD3, pin 5), which the article connects through a capacitor and a resistor
divider to the audio input. In `board.json` it is pin PD3, signal `audioDac5`, read by the existing `r2rDac-phasor`
audio driver as its MSB (a 0 / 2.5 V square, the driver's 10 µF coupling takes the DC away); the capacitor and divider
values are not on the schematic picture, so the level and filtering are assumptions. The emulator models the OC2B pin
only for this use (`Timer2Profile`: CTC, TOP = OCR2A, toggle on OCR2B, prescaler from the CS bits, pin output
enabled by DDRD): PORTD writes to PD3 are video data in the tutorial and are not sound. The audio is a generator: no
audio input.
The board has no video input and no mux.

The article's other build, Slime2k's SMD "AVRmario" board (`firmware/avga/SuperMario/`), is wired differently: an
ATmega16 with the pixels on PORTA, line sync on PD4 (OC1B) and vertical sync on PD5 (`SuperMario/config_hw.h`). It is
not modelled; firmware built for it (`Pacman/pacman2.hex`, not registered) does not run on this board.

## PAL / NTSC composite view

When PB2 (composite sync) has a line time within 3 % of PAL's 64 µs or NTSC's 63.56 µs (the nearer one wins), the
same signal is also offered as a PAL or NTSC composite: luma (Rec. 601 of the RGB) on PB2's sync, black-and-white.
The Pacman and Mario images qualify (PAL); the AVGA library's `NTSC` timing (none of the supplied images uses it; the
NTSC path is tested with a synthetic signal) would give 320×240 fields. The
640×480 tutorial (31.4 kHz) does not and stays an RGB monitor only. The RGB monitor is unchanged.

- Raw view: the screen's Raw toggle shows the PAL / NTSC decoding of that signal.
- Scope: a composite trace, plus optional Red / Green / Blue / Sync / VSync channel traces (off by default, enabled
  in the scope's trace menu).
- Chain: a downstream TV or board receives the derived composite like any PAL / NTSC board output (lines are retimed to
  exactly the standard's, and an NTSC frame is cut from the newest signal). Emulator-only; not tested in a browser.
