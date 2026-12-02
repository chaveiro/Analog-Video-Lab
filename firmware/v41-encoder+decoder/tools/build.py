#!/usr/bin/env python3
"""Build the flash and EEPROM images of every program listed in ../firmware.json with avra.

For each `firmware` entry: assembles `asm` and writes `hex` (flash, Intel HEX) and `eeprom` (the full EEPROM
image, erased bytes FF, Intel HEX). encoder-v2.asm is regenerated from encoder.tpl first (tools/gen_encoder.py).
encoder-v1.asm / encoder-v1.hex (the first encoder, without the advanced sync) are not in firmware.json and are
kept as they are.
Assembler by-products stay in a temporary folder.

Usage: python3 firmware/v41-encoder+decoder/tools/build.py        (needs avra on the PATH, or AVRA=/path/to/avra)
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
# The encoder the build generates (tools/gen_encoder.py, from encoder.tpl): v2, with the advanced-sync blocks.
ENCODER_ASM = 'encoder-v2.asm'
# EEPROM size per MCU model (bytes).
EEPROM_BYTES = {'AT90S1200': 64}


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


def write_ihex(path, image, width=16):
    """Write `image` as Intel HEX records of `width` bytes, LF line ends."""
    lines = []
    for address in range(0, len(image), width):
        chunk = image[address:address + width]
        record = bytes([len(chunk), address >> 8, address & 0xFF, 0]) + chunk
        lines.append(':%s%02X' % (record.hex().upper(), -sum(record) & 0xFF))
    lines.append(':00000001FF')
    with open(path, 'w', newline='\n') as out:
        out.write('\n'.join(lines) + '\n')


def build(entry):
    if entry['mcu'] not in EEPROM_BYTES:
        sys.exit(f"{entry['id']}: unknown MCU {entry['mcu']} (add its EEPROM size to EEPROM_BYTES)")
    with tempfile.TemporaryDirectory() as tmp:
        flash, eep = os.path.join(tmp, 'flash.hex'), os.path.join(tmp, 'eeprom.hex')
        result = subprocess.run([AVRA, '-o', flash, '-e', eep, '-d', os.path.join(tmp, 'debug.obj'), entry['asm']],
                                cwd=FW, capture_output=True, text=True)
        if result.returncode or not os.path.isfile(flash):
            sys.exit(f"{entry['asm']}: avra failed\n{result.stdout}{result.stderr}")
        # Flash: avra's records as they are, LF line ends.
        with open(flash) as source, open(os.path.join(FW, entry['hex']), 'w', newline='\n') as out:
            out.write(''.join(line.rstrip('\r\n') + '\n' for line in source if line.strip()))
        # EEPROM: the whole memory, bytes the source does not set stay erased (FF).
        if entry.get('eeprom'):
            size = EEPROM_BYTES[entry['mcu']]
            image = bytearray([0xFF] * size)
            for address, byte in (read_ihex(eep) if os.path.isfile(eep) else {}).items():
                if address >= size:
                    sys.exit(f"{entry['asm']}: EEPROM byte at {address} beyond {size} bytes")
                image[address] = byte
            write_ihex(os.path.join(FW, entry['eeprom']), bytes(image))
    print(f"{entry['asm']} -> {entry['hex']}" + (f" + {entry['eeprom']}" if entry.get('eeprom') else ''))


def main():
    if not shutil.which(AVRA):
        sys.exit(f'{AVRA} not found: install avra or set AVRA=/path/to/avra')
    subprocess.run([sys.executable, os.path.join(HERE, 'gen_encoder.py')], check=True)
    with open(os.path.join(FW, 'firmware.json')) as manifest:
        entries = [entry for entry in json.load(manifest)['firmware'] if entry.get('asm')]
    if ENCODER_ASM not in (entry['asm'] for entry in entries):
        sys.exit(f'firmware.json has no program with "asm": "{ENCODER_ASM}" (the encoder v2 this build generates)')
    for entry in entries:
        build(entry)


if __name__ == '__main__':
    main()
