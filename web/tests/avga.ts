import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { audioDriverNamed } from '../src/drivers/audio/audioDrivers.ts'
import { isAvgaRgbOutput } from '../src/drivers/board/avgaOutput.ts'
import { OUTPUT } from '../src/drivers/board/boardOutput.ts'
import { controlIndex } from '../src/drivers/keymap/keymapDriver.ts'
import { mcuProfile } from '../src/emulator/mcu.ts'
import { createLabRuntime, type RuntimeProgram } from '../src/runtime/labRuntime.ts'
import { boardWiring } from '../src/lab/wiring.ts'
import { NO_SOURCE } from '../src/drivers/video/videoDriver.ts'
import { avgaDriver } from '../src/drivers/video/avga/avgaDriver.ts'
import { ntscDriver } from '../src/drivers/video/ntsc/ntscDriver.ts'
import { palDriver } from '../src/drivers/video/pal/palDriver.ts'
import { avgaChannelChain } from '../src/drivers/video/avga/avgaChannels.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const firmware = JSON.parse(readFileSync(join(ROOT, 'firmware/avga/firmware.json'), 'utf8'))
const board = JSON.parse(readFileSync(join(ROOT, 'hardware/avga/board.json'), 'utf8'))
assert.equal(firmware.firmware.length, 3)

function canvas() {
  let drawn: Uint8ClampedArray<ArrayBufferLike> = new Uint8ClampedArray(0)
  return {
    context: {
      canvas: { width: avgaDriver.rasterWidth, height: avgaDriver.rasterHeight },
      fillStyle: '#000',
      fillRect() {},
      createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: (image: { data: Uint8ClampedArray }) => { drawn = image.data },
    } as unknown as OffscreenCanvasRenderingContext2D,
    pixels: () => drawn,
  }
}

const runtimes: Record<string, ReturnType<typeof createLabRuntime>> = {}
const timelines: Record<string, ReturnType<ReturnType<typeof createLabRuntime>['snapshot']>['boards'][string]['timeline']> = {}
for (const entry of firmware.firmware) {
  const mcu = mcuProfile(entry.mcu)
  assert.ok(mcu, `${entry.id}: MCU profile exists`)
  const program: RuntimeProgram = {
    id: entry.id,
    mcu: entry.mcu,
    clockHz: entry.clockHz,
    hex: readFileSync(join(ROOT, 'firmware/avga', entry.hex), 'utf8'),
    eeprom: new Array(mcu.eepromBytes).fill(0xff),
    wiring: boardWiring(board, audioDriverNamed(board.audioDriver)?.controls),
    inputStages: 0,
    startPhase: 0,
    chain: [],
    videoDriver: 'avga',
    keymap: Object.entries(entry.keymap ?? {}).map(([port, control]) => ({ port: port[1], bit: Number(port[2]), control: controlIndex(control as string) })),
  }
  const runtime = createLabRuntime([program], avgaDriver)
  runtimes[entry.id] = runtime
  runtime.step(avgaDriver.frameCycles, NO_SOURCE)
  const timeline = runtime.snapshot().boards[entry.id].timeline
  timelines[entry.id] = timeline
  const target = canvas()
  const lock = avgaDriver.drawFrame(target.context, [timeline], NO_SOURCE, 'tv', 'color', entry.id)
  assert.ok(timeline.codes.some(isAvgaRgbOutput), `${entry.id}: emits AVGA RGB`)
  // Line sync on PB2 (sync): 64 µs PAL lines at 19.6608 MHz, 31.8 µs VGA lines (tutorial) at 25 MHz; the wrong clock
  // gives a line no monitor locks to.
  const falls: number[] = []
  for (let index = 1; index < timeline.codes.length; index++) {
    if ((timeline.codes[index - 1] & 2) && !(timeline.codes[index] & 2)) falls.push(timeline.at[index])
  }
  const spacings = falls.slice(1).map((time, index) => time - falls[index]).sort((a, b) => a - b)
  const lineTicks = entry.id === 'avga-tutorial' ? 318 : 640
  assert.ok(Math.abs(spacings[spacings.length >> 1] - lineTicks) < 2, `${entry.id}: line period`)
  assert.equal(lock?.vertical, true, `${entry.id}: monitor detects vertical timing`)
  assert.equal(new Set(target.pixels()).size > 2, true, `${entry.id}: raster contains a color picture`)
  // The raster follows the measured lines: VGA 480 lines (640x480), the PAL-timed images 288 (384x288).
  const expected = entry.id === 'avga-tutorial' ? [640, 480] : [384, 288]
  assert.deepEqual([target.context.canvas.width, target.context.canvas.height], expected, `${entry.id}: raster size`)
  assert.match(lock?.format ?? '', new RegExp(`^AVGA ${expected[0]}×${expected[1]} · `))
}

function syntheticTimeline(seam: number, lineTicks = 640, frameLines = 625, composite = false) {
  // Two interlaced fields per frame: the second field's vertical sync sits half a line off the line grid.
  const updates: { time: number; mask: number; value: number; level?: number }[] = []
  const colors = [0xff0000, 0x00ff00, 0x0000ff, 0xffff00]
  const field = (frameLines / 2) * lineTicks
  for (let line = 0; line * lineTicks < 400_000; line++) {
    const start = line * lineTicks
    const fieldLine = Math.floor((start % field) / lineTicks)
    // Composite sync: 3 lines of equalizing, 3 of broad, 3 of equalizing half-line pulses open each field.
    if (composite && fieldLine < 9) continue
    updates.push({ time: start, mask: 2, value: 0, level: colors[(fieldLine >> 6) % colors.length] })
    updates.push({ time: start + 40, mask: 2, value: 2 })
  }
  if (composite) {
    for (let start = 0; start < 400_000; start += field) {
      for (let half = 0; half < 18; half++) {
        const width = half >= 6 && half < 12 ? lineTicks / 2 - 47 : 24
        updates.push({ time: start + half * (lineTicks / 2), mask: 2, value: 0 })
        updates.push({ time: start + half * (lineTicks / 2) + width, mask: 2, value: 2 })
      }
    }
  }
  for (let start = 0; start < 400_000; start += field) {
    updates.push({ time: start, mask: 1, value: 0 })
    updates.push({ time: start + 3100, mask: 1, value: 1 })
  }
  updates.sort((left, right) => left.time - right.time)

  const at: number[] = []
  const codes: number[] = []
  const levels: number[] = []
  let sync = 3
  let level = colors[0]
  for (let index = 0; index < updates.length;) {
    const time = updates[index].time
    let mask = 0
    let value = 0
    while (index < updates.length && updates[index].time === time) {
      const update = updates[index]
      mask |= update.mask
      value = (value & ~update.mask) | update.value
      if (update.level !== undefined) level = update.level
      index++
    }
    sync = (sync & ~mask) | value
    at.push(time)
    codes.push(OUTPUT.avgaRgb | sync)
    levels.push(level)
  }
  return {
    at: new Float64Array(at),
    codes: new Uint8Array(codes),
    levels: new Float32Array(levels),
    seam,
  }
}

const reference = canvas()
const referenceLock = avgaDriver.drawFrame(reference.context, [syntheticTimeline(50_000)], NO_SOURCE, 'tv', 'color', 'seam-reference')
assert.equal(referenceLock?.vertical, true)
const referencePixels = reference.pixels()
for (const seam of [200_000, 399_000]) {
  const shifted = canvas()
  const shiftedLock = avgaDriver.drawFrame(shifted.context, [syntheticTimeline(seam)], NO_SOURCE, 'tv', 'color', `seam-${seam}`)
  assert.equal(shiftedLock?.vertical, true)
  const reference = referencePixels
  const shiftedPixels = shifted.pixels()
  let differing = 0
  for (let index = 0; index < reference.length; index++) if (shiftedPixels[index] !== reference[index]) differing++
  assert.equal(differing, 0, `AVGA raster is stable at seam ${seam}`)
}

// An NTSC-timed signal (63.6 us lines, 525-line frame): measured as such, with the composite view (Raw / TV).
// (Its buffer is one pass of the pattern: seam at the end, so the newest frame of signal is continuous.)
const ntscSignal = syntheticTimeline(399_999, 636, 525, true)
const ntscCanvas = canvas()
const ntscLock = avgaDriver.drawFrame(ntscCanvas.context, [ntscSignal], NO_SOURCE, 'tv', 'color', 'avga-ntsc')
assert.equal(ntscLock?.compositeView, true)
assert.equal(ntscLock?.vertical, true)
assert.match(ntscLock?.format ?? '', /^AVGA 320×\d+ · 15\.7 kHz/)
const ntscView = canvas()
assert.equal(avgaDriver.drawFrame(ntscView.context, [ntscSignal], NO_SOURCE, 'raw', 'color', 'avga-ntsc-raw')?.compositeView, true)
assert.equal(ntscView.context.canvas.width, ntscDriver.rasterWidth)
const ntscTv = canvas()
const ntscOnTv = ntscDriver.drawFrame(ntscTv.context, [ntscSignal], NO_SOURCE, 'tv', 'bw', 'ntsc-avga', 'exact')
assert.equal(ntscOnTv?.vertical, true, `NTSC-timed AVGA locks an NTSC screen: ${ntscOnTv?.notes.join(' ')}`)

const incompatible = {
  at: new Float64Array([0]),
  codes: new Uint8Array([OUTPUT.avgaRgb | 3]),
  levels: new Float32Array([0xffffff]),
}
const palCanvas = canvas()
const rejected = palDriver.drawFrame(palCanvas.context, [incompatible], NO_SOURCE, 'tv', 'color', 'avga-on-pal')
assert.equal(rejected?.vertical, false)
assert.match(rejected?.notes.join(' ') ?? '', /not a PAL or NTSC composite signal/)

// PAL-compatible sync (the 64 us images) is also a composite signal: luma on PAL screens, raw view and scope; the VGA
// tutorial is not.
for (const [id, compatible] of [['avga-pacman', true], ['avga-super-mario', true], ['avga-tutorial', false]] as const) {
  const view = canvas()
  const lock = palDriver.drawFrame(view.context, [timelines[id]], NO_SOURCE, 'tv', 'bw', `pal-${id}`, 'exact')
  assert.equal(lock?.vertical, compatible, `${id}: PAL screen lock`)
  // Mario is still on its black start screen after one frame.
  if (id === 'avga-pacman') assert.equal(new Set(view.pixels()).size > 8, true, `${id}: PAL screen shows the picture`)
  if (!compatible) assert.match(lock?.notes.join(' ') ?? '', /not a PAL or NTSC composite signal/)
}
const syncLevel = palDriver.composite.signalAt([timelines['avga-pacman']], 1, 0.03, null, 'model').voltage
assert.ok(syncLevel < 0.1 || syncLevel > 0.2, 'scope reads AVGA composite voltages')
const levels = palDriver.composite.levels
const green = avgaChannelChain([timelines['avga-pacman']], 'green', levels)
assert.ok(green && green[0].levels.every((volts) => volts >= levels.black - 1e-6 && volts <= levels.peakWhite + 1e-6), 'channel trace on the picture scale')
assert.equal(avgaChannelChain([incompatible], 'red', levels)?.length, 1)
assert.equal(avgaChannelChain([{ at: new Float64Array(0), codes: new Uint8Array(0), levels: new Float32Array(0) }], 'red', levels), null)

// The picture neither hops a line (the odd field's offset line is not a picture line) nor loses the PAL vertical lock
// (the retimed frame's hole sits at the buffer's seam) whichever frame position the snapshot ends at.
for (const id of ['avga-pacman', 'avga-super-mario']) {
  const runtime = runtimes[id]
  for (let frame = 0; frame < 150; frame++) runtime.step(avgaDriver.frameCycles, NO_SOURCE)
  const firstRows = new Set<number>()
  for (let snapshot = 0; snapshot < 10; snapshot++) {
    runtime.step(avgaDriver.frameCycles * 0.37, NO_SOURCE)
    const timeline = runtime.snapshot().boards[id].timeline
    const monitor = canvas()
    avgaDriver.drawFrame(monitor.context, [timeline], NO_SOURCE, 'tv', 'color', `${id}-hop`)
    const { width, height } = monitor.context.canvas
    const pixels = monitor.pixels()
    let first = 0
    while (first < height && pixels.subarray(first * width * 4, (first + 1) * width * 4).every((value, index) => index % 4 === 3 || value === 0)) first++
    firstRows.add(first)
    const view = canvas()
    assert.equal(palDriver.drawFrame(view.context, [timeline], NO_SOURCE, 'tv', 'bw', `${id}-seam`, 'exact')?.vertical, true, `${id}: PAL lock at snapshot ${snapshot}`)
  }
  assert.equal(firstRows.size, 1, `${id}: first picture row does not hop (${[...firstRows]})`)
}

// Sound: Timer2 OC2B (PD3) is a square wave on the audio control; the tutorial never starts it (its PORTD writes to PD3
// are video data, not sound). Coin / start presses make Pacman and Mario play tones (a melody: the median note lands in the audible range).
for (const [id, plays] of [['avga-pacman', true], ['avga-super-mario', true], ['avga-tutorial', false]] as const) {
  const runtime = runtimes[id]
  const select = 1 << controlIndex('select')
  const fire = 1 << controlIndex('a')
  let events = 0
  let period = 0
  for (let frame = 0; frame < 300; frame++) {
    runtime.setControls(frame >= 100 && frame < 110 ? select : frame >= 150 && frame < 160 ? fire : frame >= 200 && frame < 210 ? select | fire : 0)
    runtime.step(avgaDriver.frameCycles, NO_SOURCE)
    if (frame % 10 !== 9) continue
    const audio = runtime.snapshot().boards[id].audio
    if (audio && audio.at.length > events) {
      events = audio.at.length
      const rises = Array.from(audio.at).filter((_, index) => audio.values[index] && !audio.values[index - 1])
      const spacings = rises.slice(1).map((time, index) => time - rises[index]).sort((a, b) => a - b)
      period = spacings[spacings.length >> 1] ?? 0
    }
  }
  if (!plays) assert.ok(events <= 1, `${id}: no sound`)
  else assert.ok(events > 20 && 1e7 / period > 200 && 1e7 / period < 5000, `${id}: Timer2 tone ${(1e7 / period).toFixed(0)} Hz`)
}
