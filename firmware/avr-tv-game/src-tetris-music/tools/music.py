#!/usr/bin/env python3
"""Compiles the songs in music/*.txt into music_data.h for the sound sequencer (sound.c).

A song file:

    # comment
    song 0                 index in the firmware (0 = A, 1 = B, 2 = C, 3 = game over)
    name Korobeiniki       shown in the generated header
    speed 5                frames (1/50 s) per sixteenth note
    bar 16                 sixteenths per bar: every | checks the bar before it
    loop yes               yes: the voices start again at their end; no: they stop
    pattern NAME: tokens   a pattern (no calls inside); continued on indented lines
    v1: tokens             the voices: v1, v2 (pulse), v3 (wave), v4 (noise)

Tokens: a note with its octave and an optional length in sixteenths (E5:4, C#4, Bb3:2; the length carries on),
r (rest), a drum on v4 (k kick, s snare, h closed hat, o open hat, t tom), @N (instrument, see sound.c),
a pattern name (NAME or NAME*3), | (bar line). Every voice must last as long as v1 (the voices loop together).
"""
import pathlib
import re
import sys

HERE = pathlib.Path(__file__).resolve().parent.parent
MUSIC = HERE / 'music'
OUT = HERE / 'music_data.h'

SAMPLE_RATE = 7812.5  # One sample every second TV line (128 us).
LOWEST = 36          # Note 0 = C2 (MIDI 36).
NOTES = 72           # C2..B7.
DRUMS = 'kshot'
NAMES = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
NOTE = re.compile(r'^([A-G])(#|b)?(\d)(?::(\d+))?$')
OTHER = re.compile(r'^([a-z])(?::(\d+))?$')
DEFINITION = re.compile(r'^(pattern\s+\w+|v[1-4])\s*:')

EV_REST, EV_LENGTH, EV_INSTR, EV_CALL, EV_RETURN, EV_LOOP, EV_STOP = 0x60, 0x70, 0x80, 0xF0, 0xF1, 0xF2, 0xF3
EV_CALL_SHORT = 0xA0  # + pattern 0-31: a one-byte call.


class SongError(Exception):
    pass


def parse_file(path):
    song = {'patterns': {}, 'voices': {}, 'loop': True, 'name': path.stem}
    current = None
    for number, raw in enumerate(path.read_text(encoding='utf-8').splitlines(), 1):
        line = raw.rstrip()
        if line.lstrip().startswith('#'):
            continue
        line = re.sub(r'\s+#.*$', '', line)
        if not line.strip():
            continue
        if line[0].isspace():
            if current is None:
                raise SongError(f'{path.name}:{number}: continuation without a voice or pattern')
            current.extend(line.split())
            continue
        key, _, rest = line.partition(' ')
        definition = DEFINITION.match(line)
        if definition:
            head, body = definition.group(1), line[definition.end():]
            if head.startswith('pattern'):
                current = song['patterns'].setdefault(head.split()[1], [])
            else:
                current = song['voices'].setdefault(int(head[1]) - 1, [])
            current.extend(body.split())
        elif key == 'song':
            song['index'] = int(rest)
        elif key == 'name':
            song['name'] = rest.strip()
        elif key == 'speed':
            song['speed'] = int(rest)
        elif key == 'bar':
            song['bar'] = int(rest)
        elif key == 'loop':
            song['loop'] = rest.strip() == 'yes'
        else:
            raise SongError(f'{path.name}:{number}: unknown line {line.strip()}')
    for field in ('index', 'speed', 'bar'):
        if field not in song:
            raise SongError(f'{path.name}: no {field}')
    if sorted(song['voices']) != [0, 1, 2, 3]:
        raise SongError(f'{path.name}: needs v1, v2, v3 and v4')
    return song


class Compiler:
    def __init__(self, song, path):
        self.song = song
        self.path = path
        self.lengths = []
        self.pattern_index = {name: index for index, name in enumerate(song['patterns'])}

    def length_code(self, sixteenths):
        frames = sixteenths * self.song['speed']
        if not 0 < frames < 256:
            raise SongError(f'{self.path.name}: length {sixteenths} is {frames} frames (1..255)')
        if frames not in self.lengths:
            self.lengths.append(frames)
        if len(self.lengths) > 16:
            raise SongError(f'{self.path.name}: more than 16 note lengths')
        return self.lengths.index(frames)

    def compile(self, tokens, voice, where, in_pattern):
        """Byte stream of `tokens`; returns (bytes, sixteenths, per-bar check state)."""
        out = []
        state = {'length': None, 'total': 0, 'bar': 0}
        self._emit(tokens, voice, where, in_pattern, out, state)
        return out, state['total']

    def _emit(self, tokens, voice, where, in_pattern, out, state):
        bar = self.song['bar']
        for token in tokens:
            if token == '|':
                if state['bar'] not in (0, bar):
                    raise SongError(f'{self.path.name} {where}: bar of {state["bar"]} sixteenths before | (bar is {bar}), at bar {state["total"] // bar + 1}')
                state['bar'] = 0
                continue
            if token.startswith('@'):
                out.append(EV_INSTR | int(token[1:]))
                continue
            name, _, times = token.partition('*')
            if name in self.song['patterns']:
                if in_pattern:
                    raise SongError(f'{self.path.name} {where}: pattern {name} called from a pattern')
                for _ in range(int(times or 1)):
                    index = self.pattern_index[name]
                    out.extend([EV_CALL_SHORT | index] if index < 32 else [EV_CALL, index])
                    # Patterns keep their own lengths: check them and count their time.
                    _, sixteenths = self.compile(self.song['patterns'][name], voice, f'pattern {name}', True)
                    state['total'] += sixteenths
                    state['bar'] += sixteenths
                    if state['bar'] % bar == 0:
                        state['bar'] = 0
                # After a call the length is unknown: set it again.
                state['length'] = None
                continue
            match = NOTE.match(token)
            other = OTHER.match(token)
            if match:
                letter, accidental, octave, length = match.groups()
                if voice == 3:
                    raise SongError(f'{self.path.name} {where}: note {token} on the noise voice')
                midi = 12 * (int(octave) + 1) + NAMES[letter] + {'#': 1, 'b': -1, None: 0}[accidental]
                code = midi - LOWEST
                if not 0 <= code < NOTES:
                    raise SongError(f'{self.path.name} {where}: {token} out of range (C2..B7)')
            elif other and (other.group(1) == 'r' or (voice == 3 and other.group(1) in DRUMS)):
                letter, length = other.groups()
                code = EV_REST if letter == 'r' else DRUMS.index(letter)
            else:
                raise SongError(f'{self.path.name} {where}: unknown token {token}')
            if length is not None:
                sixteenths = int(length)
                if state['length'] != sixteenths:
                    out.append(EV_LENGTH | self.length_code(sixteenths))
                    state['length'] = sixteenths
            elif state['length'] is None:
                state['length'] = 1
                out.append(EV_LENGTH | self.length_code(1))
            out.append(code)
            state['total'] += state['length']
            state['bar'] += state['length']

    def run(self):
        patterns = []
        for name, tokens in self.song['patterns'].items():
            data, _ = self.compile(tokens, self.voice_of_pattern(name), f'pattern {name}', True)
            patterns.append((name, data + [EV_RETURN]))
        voices = []
        totals = []
        for voice in range(4):
            data, total = self.compile(self.song['voices'][voice], voice, f'v{voice + 1}', False)
            voices.append(data + [EV_LOOP if self.song['loop'] else EV_STOP])
            totals.append(total)
        if len(set(totals)) != 1:
            raise SongError(f'{self.path.name}: voices last {totals} sixteenths: they must be equal')
        return patterns, voices, totals[0]

    def voice_of_pattern(self, name):
        for voice, tokens in self.song['voices'].items():
            if any(token.partition('*')[0] == name for token in tokens):
                return voice
        return 0


def c_bytes(data):
    return ', '.join(f'0x{byte:02X}' for byte in data)


def main():
    songs = []
    for path in sorted(MUSIC.glob('*.txt')):
        song = parse_file(path)
        compiler = Compiler(song, path)
        patterns, voices, total = compiler.run()
        songs.append((song, path, patterns, voices, total, compiler.lengths))
    songs.sort(key=lambda each: each[0]['index'])
    if [each[0]['index'] for each in songs] != list(range(len(songs))):
        raise SongError('song indexes must be 0, 1, 2, ...')

    lines = ['// Written by tools/music.py from music/*.txt: do not edit.', '']
    lines.append(f'// Phase increments of the notes C2..B7 at {SAMPLE_RATE} samples per second (65536 = one cycle per sample).')
    incs = [round(440 * 2 ** ((LOWEST + note - 69) / 12) * 65536 / SAMPLE_RATE) for note in range(NOTES)]
    lines.append('static const uint16_t note_inc[] PROGMEM = {')
    for start in range(0, NOTES, 12):
        lines.append('\t' + ', '.join(str(inc) for inc in incs[start:start + 12]) + ',')
    lines.append('};')
    total_bytes = 0
    for song, path, patterns, voices, total, lengths in songs:
        tag = f'song{song["index"]}'
        seconds = total * song['speed'] / 50
        lines += ['', f'// {song["index"]}: {song["name"]} ({path.name}): {total // song["bar"]} bars, {seconds:.1f} s{"" if song["loop"] else ", no loop"}.']
        for index, (name, data) in enumerate(patterns):
            lines.append(f'static const uint8_t {tag}_p{index}[] PROGMEM = {{ {c_bytes(data)} }}; // {name}')
            total_bytes += len(data) + 2
        names = [f'{tag}_p{index}' for index in range(len(patterns))] or ['0']
        lines.append(f'static const uint8_t* const {tag}_patterns[] PROGMEM = {{ {", ".join(names)} }};')
        for voice, data in enumerate(voices):
            lines.append(f'static const uint8_t {tag}_v{voice + 1}[] PROGMEM = {{ {c_bytes(data)} }};')
            total_bytes += len(data)
        total_bytes += 16 + 10
    lines += ['', 'static const song_t songs[] PROGMEM = {']
    for song, path, patterns, voices, total, lengths in songs:
        tag = f'song{song["index"]}'
        padded = lengths + [0] * (16 - len(lengths))
        lines.append(f'\t{{ {{ {", ".join(map(str, padded))} }}, {{ {tag}_v1, {tag}_v2, {tag}_v3, {tag}_v4 }}, {tag}_patterns }},')
    lines.append('};')
    OUT.write_text('\n'.join(lines) + '\n', encoding='utf-8')
    print(f'{OUT.name}: {len(songs)} songs, about {total_bytes} bytes of song data')


if __name__ == '__main__':
    try:
        main()
    except SongError as error:
        sys.exit(f'music.py: {error}')
