"""Phasor board schematic (IEC symbols), drawn from firmware/phasor/schematics/schematic.txt.

Usage (needs schemdraw: pip install schemdraw, in a venv):
    python3 hardware/phasor/tools/schematic.py
writes hardware/phasor/schematic.svg (transparent background); convert to PNG on white with
    ffmpeg -i hardware/phasor/schematic.svg -f lavfi -i color=white -filter_complex \
      "[0]scale=2400:-1[s];[1][s]scale2ref[bg][s];[bg][s]overlay=shortest=1,format=rgb24" \
      -frames:v 1 hardware/phasor/schematic.png
"""
import os
import sys
import schemdraw
import schemdraw.elements as elm

schemdraw.use('svg')
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'schematic.svg')

STEP = 2.2       # ladder node spacing
RUNG = 2.4       # 2R resistor length (vertical)
FONT = 11

d = schemdraw.Drawing(show=False)
d.config(fontsize=FONT, unit=2.2, bgcolor='white', lw=1.2)


def net(at, name, side='top'):
    """Open terminal with a net name."""
    d.add(elm.Dot(open=True).at(at).label(name, loc=side, fontsize=FONT - 1))


def ladder(x, y, inputs, out_label=None):
    """R-2R ladder drawn left (LSB) to right (MSB): 2K rungs up to the inputs, 1K between nodes, 2K to GND at the
    LSB end. Returns the output node (MSB)."""
    d.add(elm.ResistorIEC().at((x, y)).down().length(RUNG).label('2K', loc='bottom'))
    d.add(elm.Ground())
    node = (x, y)
    for index, name in enumerate(inputs):
        node = (x + index * STEP, y)
        d.add(elm.Dot().at(node))
        rung = d.add(elm.ResistorIEC().at(node).up().length(RUNG).label('2K', loc='bottom'))
        net(rung.end, name)
        if index + 1 < len(inputs):
            d.add(elm.ResistorIEC().at(node).right().length(STEP).label('1K'))
    return node


def video_dac(x, y, inputs, enable, title, follower):
    """One nibble DAC with its output node, base resistor, BC547C follower and the gating diode."""
    d.add(elm.Label().at((x - 1.2, y + RUNG + 1.6)).label(title, fontsize=FONT + 1, halign='left'))
    out = ladder(x, y, inputs)
    # Output node: 2K to VCC, 442R to GND, 442R to the base.
    d.add(elm.Line().at(out).right().length(1.6))
    node = d.here
    d.add(elm.Dot())
    d.add(elm.ResistorIEC().at(node).up().length(RUNG).label('2K', loc='bottom'))
    d.add(elm.Vdd().label('+5 V'))
    d.add(elm.ResistorIEC().at(node).down().length(RUNG).label('442', loc='bottom'))
    d.add(elm.Ground())
    d.add(elm.ResistorIEC().at(node).right().length(3.2).label('442'))
    base = d.here
    d.add(elm.Dot())
    q = d.add(elm.BjtNpn(circle=True).anchor('base').at(base).label(follower + '\nBC547C', loc='right', ofst=(0.2, 0)))
    d.add(elm.Line().at(q.collector).up().length(0.6))
    d.add(elm.Vdd().label('+5 V'))
    # Diode from the base (anode) to the timer pin (cathode): low pulls this base down.
    d.add(elm.Diode().at(base).down().length(2.4).label('1N4148', loc='bottom'))
    net(d.here, enable, side='bottom')
    return q.emitter


# --- ATmega88 ------------------------------------------------------------------------------------------------
pins = [
    elm.IcPin(name='PD0', pin='2', side='left', anchorname='PD0'),
    elm.IcPin(name='PD1', pin='3', side='left', anchorname='PD1'),
    elm.IcPin(name='PD2', pin='4', side='left', anchorname='PD2'),
    elm.IcPin(name='PD3', pin='5', side='left', anchorname='PD3'),
    elm.IcPin(name='PD4', pin='6', side='left', anchorname='PD4'),
    elm.IcPin(name='PD5', pin='11', side='left', anchorname='PD5'),
    elm.IcPin(name='PD6 (AIN0)', pin='12', side='left', anchorname='PD6'),
    elm.IcPin(name='PD7 (AIN1)', pin='13', side='left', anchorname='PD7'),
    elm.IcPin(name='XTAL1', pin='9', side='left', anchorname='XTAL1'),
    elm.IcPin(name='XTAL2', pin='10', side='left', anchorname='XTAL2'),
    elm.IcPin(name='PC0', pin='23', side='right', anchorname='PC0'),
    elm.IcPin(name='PC1', pin='24', side='right', anchorname='PC1'),
    elm.IcPin(name='PC2', pin='25', side='right', anchorname='PC2'),
    elm.IcPin(name='PC3', pin='26', side='right', anchorname='PC3'),
    elm.IcPin(name='PC4', pin='27', side='right', anchorname='PC4'),
    elm.IcPin(name='PC5', pin='28', side='right', anchorname='PC5'),
    elm.IcPin(name='PB1 (OC1A)', pin='15', side='right', anchorname='PB1'),
    elm.IcPin(name='PB2 (OC1B)', pin='16', side='right', anchorname='PB2'),
    elm.IcPin(name='PB3 (MOSI)', pin='17', side='right', anchorname='PB3'),
    elm.IcPin(name='PB4 (MISO)', pin='18', side='right', anchorname='PB4'),
    elm.IcPin(name='PB5 (SCK)', pin='19', side='right', anchorname='PB5'),
    elm.IcPin(name='PB0', pin='14', side='right', anchorname='PB0'),
    elm.IcPin(name='PC6 (RESET)', pin='1', side='right', anchorname='RESET'),
    elm.IcPin(name='VCC', pin='7', side='left', anchorname='VCC'),
    elm.IcPin(name='AVCC', pin='20', side='left', anchorname='AVCC'),
    elm.IcPin(name='AREF', pin='21', side='left', anchorname='AREF'),
    elm.IcPin(name='GND', pin='8', side='left', anchorname='GND'),
    elm.IcPin(name='GND', pin='22', side='left', anchorname='GND2'),
]
ordered = [p for p in pins if p.side in ('left', 'right')][::-1] + [p for p in pins if p.side not in ('left', 'right')]
ic = d.add(elm.Ic(pins=ordered, size=(9, 15), pinspacing=1.0, edgepadH=0.6, leadlen=0.8,
                  label='ATmega88\n17.73447 MHz', lblsize=FONT + 3).at((0, 0)))

left_nets = {'PD0': 'videoDacA0', 'PD1': 'videoDacA1', 'PD2': 'videoDacA2', 'PD3': 'videoDacA3',
             'PD4': 'videoDacB0', 'PD5': 'videoDacB1', 'PD6': 'videoDacB2', 'PD7': 'videoDacB3',
             'XTAL1': 'XTAL1', 'XTAL2': 'XTAL2'}
for pin, name in left_nets.items():
    d.add(elm.Line().at(getattr(ic, pin)).left().length(0.6))
    d.add(elm.Dot(open=True).label(name, loc='left', fontsize=FONT - 1))
right_nets = {'PC0': 'audioDac0', 'PC1': 'audioDac1', 'PC2': 'audioDac2', 'PC3': 'audioDac3', 'PC4': 'audioDac4',
              'PC5': 'audioDac5', 'PB1': 'videoEnableB (OC1A)', 'PB2': 'videoEnableA (OC1B)',
              'PB3': 'MOSI (ISP)', 'PB4': 'MISO (ISP)', 'PB5': 'SCK (ISP)', 'RESET': 'RESET (ISP)'}
for pin, name in right_nets.items():
    d.add(elm.Line().at(getattr(ic, pin)).right().length(0.6))
    d.add(elm.Dot(open=True).label(name, loc='right', fontsize=FONT - 1))
d.add(elm.Line().at(ic.PB0).right().length(0.6))
d.add(elm.Label().label('n.c.', loc='right', fontsize=FONT - 1))
for pin in ('VCC', 'AVCC'):
    d.add(elm.Line().at(getattr(ic, pin)).left().length(0.6))
    d.add(elm.Vdd().label('+5 V'))
for pin in ('GND', 'GND2'):
    d.add(elm.Line().at(getattr(ic, pin)).left().length(0.6))
    d.add(elm.Ground())
d.add(elm.Line().at(ic.AREF).left().length(0.6))
d.add(elm.Label().label('n.c.', loc='left', fontsize=FONT - 1))

# --- Crystal -------------------------------------------------------------------------------------------------
cx, cy = 19, 1
d.add(elm.Label().at((cx - 1, cy + 2.2)).label('Clock', fontsize=FONT + 1, halign='left'))
net((cx, cy), 'XTAL1', side='left')
d.add(elm.Line().at((cx, cy)).right().length(1.2))
left = d.here
d.add(elm.Dot())
d.add(elm.Crystal().right().length(3).label('17.73447 MHz'))
right = d.here
d.add(elm.Dot())
d.add(elm.Line().right().length(1.2))
net(d.here, 'XTAL2', side='right')
for at in (left, right):
    d.add(elm.Capacitor().at(at).down().length(2.2).label('22 pF', loc='bottom'))
    d.add(elm.Ground())

# --- Video: two nibble DACs, diode-gated emitter followers ---------------------------------------------------
vx, vy = -25, 11
emitter_a = video_dac(vx, vy, ['videoDacA0', 'videoDacA1', 'videoDacA2', 'videoDacA3'], 'videoEnableA (OC1B)',
                      'Video DAC A: PD0-PD3', 'Q1')
emitter_b = video_dac(vx, vy - 10.5, ['videoDacB0', 'videoDacB1', 'videoDacB2', 'videoDacB3'], 'videoEnableB (OC1A)',
                      'Video DAC B: PD4-PD7', 'Q2')
# Emitters tied: the video output.
bus_x = emitter_a[0] + 3.2
d.add(elm.Line().at(emitter_a).right().tox(bus_x))
d.add(elm.Line().down().toy(emitter_b[1]))
join = d.here
d.add(elm.Dot())
d.add(elm.Line().at(emitter_b).right().tox(bus_x))
d.add(elm.Line().at(join).right().length(1.5))
d.add(elm.Dot(open=True).label('VIDEO OUT\n(RCA, into the TV 75 \u03a9)', loc='right', fontsize=FONT))

# --- Sound: 6-bit R-2R into 10 uF ------------------------------------------------------------------------------
ax, ay = 18, 11
d.add(elm.Label().at((ax - 1.2, ay + RUNG + 1.6)).label('Sound DAC: PC0-PC5', fontsize=FONT + 1, halign='left'))
out = ladder(ax, ay, ['audioDac0', 'audioDac1', 'audioDac2', 'audioDac3', 'audioDac4', 'audioDac5'])
d.add(elm.Capacitor(polar=True).at(out).right().length(3).label('10 \u00b5F', loc='bottom'))
d.add(elm.Dot(open=True).label('SOUND OUT\n(RCA)', loc='right', fontsize=FONT))

# --- Notes -----------------------------------------------------------------------------------------------------
d.add(elm.Label().at((-26, -6)).label(
    'Phasor (Linus \u00c5kesson, 2010), redrawn from firmware/phasor/schematics/schematic.txt\n'
    'Net names = hardware/phasor/board.json signals. +5 V from a regulator on the +9 V input (board photo).\n'
    'Timer1 OC1A / OC1B (fast PWM, 2 cycles high / 2 low, complementary) pick DAC A or B every 2 cycles.',
    fontsize=FONT - 1, halign='left'))

d.save(OUT)
print('saved', OUT)
