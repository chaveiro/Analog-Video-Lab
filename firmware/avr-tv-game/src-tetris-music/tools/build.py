#!/usr/bin/env python3
"""Builds the AVR TV Game with music (avr-gcc, avr-libc) and checks it.

    python3 tools/build.py           build in a temp folder; compare with the committed AVR-TV-Game-Music.hex
    python3 tools/build.py --write   build and replace AVR-TV-Game-Music.hex

Runs tools/music.py (music/*.txt -> music_data.h) through the Makefile, then checks that the image fits the
ATmega168 (16 KB flash) and that the RAM leaves the stack at least STACK_MIN bytes below the sound ring
(0x400-0x4FF, sound.h).
"""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

FOLDER = Path(__file__).resolve().parent.parent
HEX = FOLDER / 'AVR-TV-Game-Music.hex'
FLASH = 16384
STACK_TOP = 0x3FF
STACK_MIN = 150


def symbol(elf, name):
    for line in subprocess.run(['avr-nm', str(elf)], check=True, capture_output=True, text=True).stdout.splitlines():
        parts = line.split()
        if parts[-1] == name:
            return int(parts[0], 16) & 0xFFFF
    raise SystemExit(f'build.py: no symbol {name} in {elf}')


def main():
    write = '--write' in sys.argv[1:]
    with tempfile.TemporaryDirectory() as tmp:
        built = Path(tmp) / HEX.name
        subprocess.run(['make', '--no-print-directory', f'BUILD={tmp}', f'HEX={built}'], cwd=FOLDER, check=True)
        elf = Path(tmp) / 'game.elf'
        sizes = subprocess.run(['avr-size', '-A', str(elf)], check=True, capture_output=True, text=True).stdout
        flash = sum(int(line.split()[1]) for line in sizes.splitlines() if line.startswith(('.text', '.data')))
        ram_end = symbol(elf, '__bss_end')
        stack = STACK_TOP - ram_end + 1
        print(f'flash {flash} / {FLASH} bytes, RAM 0x100-0x{ram_end - 1:03X}, stack {stack} bytes (0x{ram_end:03X}-0x{STACK_TOP:03X}), sound ring 0x400-0x4FF')
        if flash > FLASH:
            raise SystemExit('build.py: the image does not fit the flash')
        if stack < STACK_MIN:
            raise SystemExit(f'build.py: less than {STACK_MIN} bytes of stack')
        if write:
            shutil.copyfile(built, HEX)
            print(f'written {HEX.relative_to(FOLDER)}')
        elif not HEX.exists() or HEX.read_bytes() != built.read_bytes():
            raise SystemExit(f'build.py: {HEX.name} differs from the build (run with --write after reviewing)')
        else:
            print(f'{HEX.name} matches the build')


if __name__ == '__main__':
    main()
