#!/usr/bin/env python3
"""Prepare the Phasor images for the lab (the original files are never rewritten).

The flash image (firmware/flash.hex) and the raw EEPROM image (firmware/eeprom.raw, 512 bytes of compressed
picture data) come from Linus Åkesson's release (lft-phasor-src.tgz) and are kept as they are. The flash image was
built with avr-gcc from src/ (`make`, see src/Makefile); this tool does not rebuild it. It checks the flash image
(Intel HEX checksums, size) and writes the EEPROM image as Intel HEX (16 bytes per record, LF line ends) to
../phasor-eeprom.hex, the format firmware.json `eeprom` takes.

Usage: python3 firmware/phasor/tools/build.py
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FW = os.path.dirname(HERE)
FLASH = os.path.join(FW, 'firmware', 'flash.hex')
EEPROM_RAW = os.path.join(FW, 'firmware', 'eeprom.raw')
EEPROM_HEX = os.path.join(FW, 'phasor-eeprom.hex')
FLASH_BYTES = 8192
EEPROM_BYTES = 512


def check_flash(path):
    """Size of the program in an Intel HEX file; exits on a bad checksum."""
    top = 0
    with open(path) as source:
        for number, line in enumerate(source, 1):
            line = line.strip()
            if not line.startswith(':'):
                continue
            record = bytes.fromhex(line[1:])
            if sum(record) & 0xff:
                sys.exit(f'{path}:{number}: bad checksum')
            count, address, kind = record[0], int.from_bytes(record[1:3], 'big'), record[3]
            if kind == 0:
                top = max(top, address + count)
            elif kind == 1:
                break
    if top > FLASH_BYTES:
        sys.exit(f'{path}: {top} bytes, more than the ATmega88 flash ({FLASH_BYTES})')
    return top


def ihex(data, width=16):
    lines = []
    for address in range(0, len(data), width):
        chunk = data[address:address + width]
        record = bytes([len(chunk), address >> 8, address & 0xff, 0]) + chunk
        lines.append(':' + record.hex().upper() + f'{(-sum(record)) & 0xff:02X}')
    lines.append(':00000001FF')
    return '\n'.join(lines) + '\n'


def main():
    size = check_flash(FLASH)
    print(f'firmware/flash.hex: {size} bytes ({size // 2} words), checksums OK')
    with open(EEPROM_RAW, 'rb') as source:
        data = source.read()
    if len(data) != EEPROM_BYTES:
        sys.exit(f'{EEPROM_RAW}: {len(data)} bytes, expected {EEPROM_BYTES}')
    with open(EEPROM_HEX, 'w', newline='\n') as out:
        out.write(ihex(data))
    print(f'firmware/eeprom.raw -> phasor-eeprom.hex ({len(data)} bytes)')


if __name__ == '__main__':
    main()
