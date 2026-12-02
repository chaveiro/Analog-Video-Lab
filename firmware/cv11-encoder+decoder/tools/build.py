#!/usr/bin/env python3
"""Build the CV11 firmware with avra and check the reconstructed decoder against the original image.

For each `firmware` entry of ../firmware.json with an `asm` source: assembles it and writes `hex` (flash, Intel
HEX, LF line ends). CV11f.hex is the original flash image and is never rewritten: its entry is assembled from the
reconstructed CV11f.asm and compared with it byte for byte instead. Neither program uses the EEPROM. Assembler
by-products stay in a temporary folder.

Usage: python3 firmware/cv11-encoder+decoder/tools/build.py        (needs avra on the PATH, or AVRA=/path/to/avra)
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
FW = os.path.dirname(HERE)
AVRA = os.environ.get('AVRA', 'avra')
# Original images: the build checks that the source reproduces them and leaves the file as it is.
ORIGINAL = {'CV11f.hex'}


def read_ihex(path):
    """Data bytes of an Intel HEX file: {address: byte}."""
    data, base = {}, 0
    with open(path) as source:
        for line in source:
            line = line.strip()
            if not line.startswith(':'):
                continue
            count, address, kind = int(line[1:3], 16), int(line[3:7], 16), int(line[7:9], 16)
            payload = bytes.fromhex(line[9:9 + 2 * count])
            if kind == 0:
                for offset, byte in enumerate(payload):
                    data[base + address + offset] = byte
            elif kind == 2:
                base = int.from_bytes(payload, 'big') << 4
            elif kind == 4:
                base = int.from_bytes(payload, 'big') << 16
            elif kind == 1:
                break
    return data


def build(entry):
    with tempfile.TemporaryDirectory() as tmp:
        flash = os.path.join(tmp, 'flash.hex')
        result = subprocess.run([AVRA, '-o', flash, '-e', os.path.join(tmp, 'eeprom.hex'), '-d', os.path.join(tmp, 'debug.obj'),
                                 entry['asm']], cwd=FW, capture_output=True, text=True)
        if result.returncode or not os.path.isfile(flash):
            sys.exit(f"{entry['asm']}: avra failed\n{result.stdout}{result.stderr}")
        target = os.path.join(FW, entry['hex'])
        if entry['hex'] in ORIGINAL:
            built, original = read_ihex(flash), read_ihex(target)
            if built != original:
                differ = sorted(address // 2 for address in set(built) | set(original) if built.get(address) != original.get(address))
                sys.exit(f"{entry['asm']} does not reproduce {entry['hex']}: words {', '.join(f'{word:03X}' for word in sorted(set(differ))[:16])}")
            print(f"{entry['asm']} == {entry['hex']} ({len(built) // 2} words, original image kept)")
            return
        with open(flash) as source, open(target, 'w', newline='\n') as out:
            out.write(''.join(line.rstrip('\r\n') + '\n' for line in source if line.strip()))
    print(f"{entry['asm']} -> {entry['hex']}")


def main():
    if not shutil.which(AVRA):
        sys.exit(f'{AVRA} not found: install avra or set AVRA=/path/to/avra')
    with open(os.path.join(FW, 'firmware.json')) as manifest:
        for entry in json.load(manifest)['firmware']:
            if entry.get('asm'):
                build(entry)


if __name__ == '__main__':
    main()
