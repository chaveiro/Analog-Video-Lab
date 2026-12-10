# AVR TV Game (Tetris and Snake)

Ben Ryves's [AVR TV Game](https://benryves.com/avr-tv-game) (version 2.0, 2009-12-05): Tetris and Snake for an
ATmega168 at 20 MHz, on a PAL TV, with a very simple circuit. A menu at power-up picks Tetris, Snake or Options. The
picture is his *tvText* library: a 24 × 16 character text screen (8-pixel-wide characters), drawn in black on white
(inverted). It runs on the [AVR TV Game board](../../hardware/avr-tv-game/README.md) (two resistors and six buttons);
there is no video input and no sound. A second program, [Tetris with music](#tetris-with-music), is this
repository's addition: the same games with Game Boy style music and sound effects on a 5-bit DAC added to the board.

The files in [`src/`](src) are the author's, kept as released (the
[original zip](https://benryves.com/uploads/files/tvtext/tetris-and-snake-2.0-2009.12.05.zip)), with their
[`licence.txt`](src/licence.txt) (MIT, © 2009 Ben Ryves). This README replaces the original
[`readme.txt`](src/readme.txt) (one line: *an implementation of Tetris and Snake for the ATmega168 by Ben Ryves*).
Martin Šustek's version adds Sokoban ([his site](http://www.martin-sustek.cz/avr-tv-game-sokoban/), Czech); it is not
included.

## Manifest

| Program | Board | MCU, clock | Input → output | Flash / EEPROM |
|---|---|---|---|---|
| `avr-tv-game` (Tetris & Snake) | [`avr-tv-game`](../../hardware/avr-tv-game/README.md) | ATmega168, 20 MHz | `none` → `tv1` (screen *AVR TV Game*) | `src/AVR TV Game.hex` (original, avr-gcc build of `src/`) / erased (`null`) |
| `avr-tv-game-tetris-music` (Tetris with adapted music) | [`avr-tv-game`](../../hardware/avr-tv-game/README.md) | ATmega168, 20 MHz | `none` → `tv2` (screen *AVR TV Game*) | `src-tetris-music/AVR-TV-Game-Music.hex` (avr-gcc build of `src-tetris-music/`) / erased (`null`) |

Ports mapped to the board's signals: PB0 `syncOut`, PD7 `videoOut`, PC0–PC5 `buttonLeft`, `buttonRight`, `buttonUp`,
`buttonDown`, `buttonFire1`, `buttonFire2`; the music program also PB1–PB5 `audioDac1`–`audioDac5` (the sound DAC).
`keymap` plays the buttons from the lab's virtual joystick: PC0 `left`,
PC1 `right`, PC2 `up`, PC3 `down`, PC4 `a` (Fire 1), PC5 `b` (Fire 2). `input` is `none`: the program makes the whole
signal. No `asm`: the image is built with avr-gcc, not with the lab's avra tools (no makefile was released).

## How it works

From the source ([`src/tvtext/driver.S`](src/tvtext/driver.S), [`src/tvtext/tvtext.c`](src/tvtext/tvtext.c),
[`src/main.c`](src/main.c)):

- **One interrupt per sync edge.** Timer1 runs at the CPU clock in CTC mode (mode 4, TOP = OCR1A) and raises
  `TIMER1_COMPA_vect` at each step of the signal. The handler jumps to the next step through a function pointer and
  sets OCR1A to that step's length (`cycles_us(us) = us × 20 − 1`).
- **Jitter correction.** The interrupt is entered after an instruction of 1 to 4 cycles. The handler leaves CTC
  (`TCCR1B = CS10`: normal mode, the count goes on), reads `TCNT1L` and spends 2 to 4 cycles more on its low two
  bits, so the picture starts on the same cycle on every line; it sets CTC again on exit.
- **Field.** 5 broad pulses (28 µs low, 4 µs high), 6 short pulses (4 µs low, half lines), 304 picture lines (4 µs
  sync, 60 µs of back porch and picture), 6 short pulses: 312.5 lines, the same every field (progressive, 50 Hz).
- **Picture.** 16 text rows of 24 characters, placed by `tvtext_offset_x` / `tvtext_offset_y`: each font row byte
  goes out on PORTD bit 7 one pixel at a time (`TVTEXT_PICTURE_BIT` must be 7). The whole port is
  written, so PD0–PD6 are not usable: a pixel is 5 cycles (4 MHz), and the fastest way to send it is one `OUT PORTD`
  of the font byte followed by a `ROL` that moves the next pixel to bit 7 (setting one pin with `SBI` / `CBI` would
  need a test and a branch per pixel: wider, uneven pixels). The other bits carry the rest of the shifted byte.
  `TVTEXT_INVERTED` (set in `main`) XORs every byte: black on white. A grey level exists on these two resistors
  (PD7 high with PB0 low: 0.64 V) but not per pixel: PB0 low beside a black pixel is a sync level (0 V), and the
  5-cycle pixel leaves no time for a second `OUT`; greys are dithered patterns (the font's 25 / 50 / 75 % blocks).
- **Joypad.** The buttons pull PC0–PC5 to GND; `main` turns the pull-ups on and reads `~PINC`.

## Controls

| Screen | Arrows (↑ ↓ ← →) | Fire 1 (Z) | Fire 2 (X) |
|---|---|---|---|
| menu | Up / Down: choose Tetris, Snake or Options | start it | |
| Tetris level, Snake maze and speed | pick | confirm | back to the menu (level, maze) |
| Tetris | Left / Right: move; Up: rotate; Down (held): drop | rotate | |
| Snake | steer | | |
| Options | move the picture to fit the TV | back to the menu | invert the screen |
| game over | | back | |

## Build (author's release)

The release has no makefile. Build `src/` with avr-gcc for the ATmega168 at `F_CPU` 20000000 (the video driver
counts 20 cycles per µs) and program the flash with the 20 MHz external crystal fuses. The lab does not rebuild it:
it runs the released image.

## In the lab

- **MCU:** the emulator's ATmega168 profile (`web/src/emulator/mcu.ts`): the ATmega88 with 8K words flash and
  two-word vectors, Timer1 in CTC (mode 4) and normal mode with its compare A interrupt (TIMSK1 / TIFR1) and TCNT1
  reads, as the driver's jitter correction needs. Timer2 is not modelled (unused).
- **Board:** `resistor-sum` turns PB0 and PD7 into the video output, `buttons-to-gnd` the joypad (see the
  [board notes](../../hardware/avr-tv-game/README.md#in-the-lab)).
- **Keys:** the lab's virtual joystick plays the buttons from the keyboard: arrows, Z (Fire 1), X (Fire 2), while the
  page has the focus (not in a form field). firmware.json `keys` could map other keys (`KeyboardEvent.code`).
- **TV screen:** the PAL composite receiver, locked, with the warning sign listing what departs from the standard
  (4 µs line syncs, 28 µs broad pulses, no equalizing pulses, progressive fields).
- **Validation (emulator only):** the menu, Tetris and Snake run and are played from the keyboard; the regression
  test (`web/tests/regression.ts`) runs the menu with Down pressed. About 30 ms of emulation per 20 ms frame headless
  in a VM (as the Phasor demo).

## Tetris with music

[`src-tetris-music/`](src-tetris-music) is a copy of `src/` (the original stays as released) with a sound engine in
the spirit of the Game Boy's: two pulse voices (12.5 / 25 / 50 % duty), a wave voice (32-sample waves) and a noise
voice (15- or 7-bit shift register), with volume envelopes, mixed into a 5-bit R-2R DAC on PB1–PB5 (the board's
[sound DAC](../../hardware/avr-tv-game/README.md#sound-dac)), one sample every second TV line (7 812.5 Hz). Its
video driver also gives the TV PAL's sync widths and pulse counts (see [Video timing](#video-timing)).

### Music and sound effects

The songs are text files in [`src-tetris-music/music/`](src-tetris-music/music), arranged for this engine; no
Game Boy data (ROM, note tables, sound effects) is used or copied:

- **Music A**: Korobeiniki, the Russian folk song Tetris made famous (traditional melody, public domain), in the
  form the Game Boy plays it: the tune at once, the verse twice, the slow part twice, round again (32 bars, 51 s).
  The arrangement is this firmware's: square lead, off-beat chords, octave bass, kick and snare; in the slow part a
  held lead over soft pads.
- **Music B**: *Arpeggio Run*, a new tune written for this firmware in the same spirit. Music B on the Game Boy is an
  original composition still under copyright, so it is neither reproduced nor imitated.
- **Music C**: the Menuet from J. S. Bach's French Suite No. 3 in B minor, BWV 814 (1722), the piece the Game Boy's
  Music C is based on: right hand on the square lead, left hand on the wave bass, each half twice as in the score
  (72 bars, 86 s). The notes are the Bach-Gesellschaft edition's (1863, public domain) as encoded by the
  [Mutopia Project](https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=1814) (Knute Snortum, CC BY-SA 4.0),
  converted from its LilyPond source; the Game Boy's arrangement is not used.
- **Game over**: a short phrase written for this firmware.
- **Sound effects** (new): move, rotate, piece locked, line, four lines, level up, game over, menu choice; Snake's
  food and crash. They play on the second pulse and the noise voices, over the music; the melody keeps its voice.

`tools/music.py` compiles the songs into `music_data.h`: per voice a byte stream (notes C2–B7, rests, lengths,
instruments, one-level pattern calls (one byte for patterns 0–31), loop or stop); every bar line checks the bar's
length, and every voice must last as long as the first. The file format is in the tool's docstring; the instruments
(`@0`–`@7`: duty or wave, envelope, frames of silence before the next note: only the chord stabs and the bass are
detached, the leads and pads are legato), waves and drums are in `sound.c`.

### How it plays

- **The sequencer** (`sound.c`, `sound_frame`) runs once a field, from the video interrupt at the end of the field,
  with interrupts enabled: the next video interrupts nest into it, as they interrupt the main program
  (`exit_timer1_compa_vect_sound` in `tvtext/driver.S` saves the call-clobbered registers and the interrupted
  program's SREG copy from r14, which the nested interrupts overwrite). Interrupts stay enabled up to its `RETI`: it
  puts the SREG back with the I flag set before restoring Y and Z, so no video interrupt is ever delayed (a
  `CLI` there made some sync pulses late: short equalizing pulses, missing lines). It steps the notes, envelopes and
  effects and writes the synth registers (`snd_regs`: per voice phase, increment, duty, volume).
- **Rendering** (`driver.S`, `active_display_render`): a line without text has about 1000 cycles to spare after its
  picture handler starts: it renders up to four samples (about 130 cycles each: phase accumulators, the wave from
  flash, the noise shift register) into a 256-byte ring at the top of RAM (0x400–0x4FF). The mix (0–60) gets a
  gain of 1.5, clipped to the DAC's top (the music peaks near 36: it now uses most of the 32 levels). No digital
  low-pass: with the interpolation below it made the sound dull. The text lines (256: 16
  rows of 16 lines) have no time to spare: they play 128 samples from the ring, filled on the 48 other lines and
  the vertical sync (the lowest fill measured over 30 s of play is 122 samples). At one sample a line the text block
  would need more samples than the ring and the free lines can give: the sound held every 50th of a second
  (robotic).
- **Output**: every even active line sends the next sample to PORTB (bits 1–5, read-modify-write: PB0 is the sync),
  every odd one the midpoint between it and the next (linear interpolation: the DAC moves 15 625 times a second, in
  half steps instead of 7.8 kHz stairs), rounded half to even, in 27 cycles on every path, at the start of the
  picture handler; every fourth vertical sync handler sends one too: 156 samples a field, 7 812.5 a second. Always
  rounding the midpoint down put every odd line a quarter level low on average: a steady 7.8 kHz whistle 26 dB under
  the music (45 dB under now). What high pitch remains is inherent to the rate: images of the notes around 7.8 and
  15.6 kHz (one DAC step a line) and the square waves' harmonics above 3.9 kHz folded back (about −21 dB of the
  sound's energy above 4 kHz); a capacitor from the ladder output to GND (47 nF with its 1K: about 3.4 kHz) would
  remove them on the board. More is not possible here: the
  five free PORTB pins are the only DAC bits (PB0 is the sync, PB6–PB7 the crystal, PORTD the video, PORTC the
  joypad), and a sample a line would need a bigger ring than the RAM holds.
- **Memory**: flash 16 346 of 16 384 bytes; RAM 0x100–0x366 for the data, the stack from 0x3FF down (`__stack`
  in the Makefile), the ring above it. The deepest stack measured over 30 s of play (menu, Tetris, moves, game
  over; avr8js with the free RAM painted) is 89 bytes; the compiler's frame sizes give at most about 145 bytes
  (deepest game call chain with a video interrupt and the nested sequencer). `tools/build.py` fails under 150 bytes.

### Video timing

Ben Ryves's driver makes 4 µs line syncs, 28 µs broad pulses and 4 µs short pulses (6 before the broad pulses,
5 after), which the lab's TV lists as departures from PAL. This copy uses PAL's (marked *PAL:* in `driver.S`):

| | Original | Tetris with music | PAL |
|---|---|---|---|
| Line sync | 4 µs | 4.75 µs (95 cycles) | 4.7 µs (4.5–4.9) |
| Broad pulses | 28 µs + 4 µs | 27.4 µs + 4.6 µs | 27.3 µs (27.2–27.4) |
| Equalizing pulses | 4 µs, 6 + 5 | 2.5 µs, 5 + 5 | 2.35 µs (2.25–2.45), 5 + 5 |
| Field | 312 lines, progressive | 312 lines, progressive | 312.5, interlaced |

The lab's TV measures sync pulses 0.1–0.25 µs shorter than the pin edges (it slices the band-limited signal):
the broad and equalizing pulses are 2 and 3 cycles longer than PAL's, so the TV measures them inside its
tolerances (at exactly 27.3 µs it saw some broad pulses at 27.1 µs).

- An equalizing pulse is one interrupt per half line: the handler times it itself (50 cycles between its `CBI` and
  `SBI`): at about 3 µs from interrupt to exit, the driver's one interrupt per edge cannot make a pulse that short.
- After the 5th equalizing pulse following the broad pulses, the next half line has no pulse (as line 318 of PAL's
  second field), so the active lines start on the line grid: 7.5 + 0.5 + 304 = 312 lines a field.
- The line sync's leading edge is where it was, its trailing edge 15 cycles later; the picture handler's offset delay
  is 15 cycles shorter (with the sample output: 14 loops of 3 cycles fewer), so the picture starts on the same cycle
  after the leading edge as in the original. Picture offsets below 15 act as 15 (the default).
- The fields stay progressive (312 lines): the TV still notes it; an interlaced field would need two field patterns
  half a line apart.

### Game changes

- **Menu**: Fire 2 (X) picks the music, shown under the menu: A, B, C or `-` (off); the menu plays it.
- **Titles**: under the Tetris and Snake logos, *Ben Ryves 2009*, *Sound by Chaveiro 2026* and
  *github.com/chaveiro/analog-Video-Lab* (on two lines; it replaces *www.benryves.com*) (`credits.c`).
- **Tetris, Snake**: each game starts the chosen music from the top; the game over plays its phrase once. The level,
  maze and speed forms blip on each move. Options is silent.

### Build

```sh
cd firmware/avr-tv-game/src-tetris-music
python3 tools/build.py           # music.py + make in a temp folder; checks flash, stack and the committed HEX
python3 tools/build.py --write   # after a reviewed change: replace AVR-TV-Game-Music.hex
```

Needs avr-gcc and avr-libc (`gcc-avr`, `avr-libc`, `binutils-avr`; built with avr-gcc 7.3.0). All files are
compiled with `-ffixed-r14` (the video driver keeps SREG in r14) and `-funsigned-char`, as the original was (Snake
compares `char`s with font codes above 127: with signed `char` its snake bodies and tails are not drawn); linked
with `-mrelax` (shorter calls: the image fills the flash). Fuses as the original: 20 MHz external crystal.

### In the lab

The board's `r2rDac-phasor` audio driver plays the DAC (its upper five bits, see the
[board notes](../../hardware/avr-tv-game/README.md#in-the-lab)). Validated in the emulator only: the TV holds with
no timing notes but the progressive fields, the picture starts on the same cycle after each line sync as the
original's, the menu, Tetris, Snake and the effects run, the sound ring never empties, and the DAC carries the music
(spectrum of 20 s captures: the notes' harmonics and the drums). In a VM the emulation runs slower than real time
(about 20 of 25 frames a second), so the lab's audio has gaps there.

## Files

| File | Content |
|---|---|
| [`firmware.json`](firmware.json) | manifest for the lab ([schema](../firmware.schema.json)) |
| [`src/AVR TV Game.hex`](src/AVR%20TV%20Game.hex) | the released flash image the lab runs |
| [`src/main.c`](src/main.c) | menu: game selection with previews |
| [`src/tetris.c`](src/tetris.c), [`src/snake.c`](src/snake.c), [`src/options.c`](src/options.c) | the games and the screen options |
| [`src/tvtext/`](src/tvtext) | the tvText library: the PAL video driver (`driver.S`), text functions, fonts, `config.h` (pins) |
| [`src/joypad.h`](src/joypad.h) | joypad pins (PORTC) |
| [`src/circuit.gif`](src/circuit.gif) | the circuit |
| [`src/resources/`](src/resources) | the font (PNG, FON) |
| [`src/licence.txt`](src/licence.txt) | MIT, © 2009 Ben Ryves |
| [`src-tetris-music/`](src-tetris-music) | Tetris with music: the copied sources, `sound.c` / `sound.h` (sequencer, effects, instruments), `tvtext/driver.S` (rendering and output, marked *Sound:*), `music/` (songs), `tools/music.py`, `tools/build.py`, `Makefile`, `licence.txt` (MIT, Ben Ryves) |
| [`src-tetris-music/AVR-TV-Game-Music.hex`](src-tetris-music/AVR-TV-Game-Music.hex) | its flash image (built by `tools/build.py`) |
| [`../../hardware/avr-tv-game/schematic.png`](../../hardware/avr-tv-game/schematic.png) | the full circuit with the sound DAC (in the board folder) |
