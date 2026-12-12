import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { audioDriverNamed } from '../src/drivers/audio/audioDrivers.ts'
import { isAvgaRgbOutput, OUTPUT } from '../src/drivers/board/boardOutput.ts'
import { mcuProfile } from '../src/emulator/mcu.ts'
import { createLabRuntime, type RuntimeProgram } from '../src/runtime/labRuntime.ts'
import { boardWiring } from '../src/lab/wiring.ts'
import { NO_SOURCE } from '../src/drivers/video/videoDriver.ts'
import { avgaDriver } from '../src/drivers/video/avga/avgaDriver.ts'
import { palDriver } from '../src/drivers/video/pal/palDriver.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const firmware = JSON.parse(readFileSync(join(ROOT, 'firmware/avga/firmware.json'), 'utf8'))
const board = JSON.parse(readFileSync(join(ROOT, 'hardware/avga/board.json'), 'utf8'))
assert.equal(firmware.firmware.length, 4)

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
  }
  const runtime = createLabRuntime([program], avgaDriver)
  runtime.step(avgaDriver.frameCycles, NO_SOURCE)
  const timeline = runtime.snapshot().boards[entry.id].timeline
  const target = canvas()
  const lock = avgaDriver.drawFrame(target.context, [timeline], NO_SOURCE, 'tv', 'color', entry.id)
  if (entry.id === 'avga-pacman2') {
    assert.equal(entry.mcu, 'ATmega16')
    assert.deepEqual(entry.pins, {
      PC0: 'buttonSpare', PC1: 'buttonFire', PC2: 'buttonLeft',
      PC3: 'buttonUp', PC4: 'buttonDown', PC5: 'buttonRight',
    })
    assert.deepEqual(entry.keymap, {
      PC0: 'right', PC1: 'left', PC2: 'up',
      PC3: 'down', PC4: 'select', PC5: 'start',
    })
    assert.equal(lock?.vertical, false, 'Pacman 2 does not sync to the AVGA board')
    assert.match(lock?.notes.join(' ') ?? '', /No horizontal sync detected/)
    continue
  }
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
}

function syntheticTimeline(seam: number) {
  // Two interlaced fields per 625-line frame: the second field's vertical sync sits half a line off the line grid.
  const updates: { time: number; mask: number; value: number; level?: number }[] = []
  const colors = [0xff0000, 0x00ff00, 0x0000ff, 0xffff00]
  for (let line = 0; line < 625; line++) {
    const start = line * 640
    const fieldLine = Math.floor((start % 200_000) / 640)
    updates.push({ time: start, mask: 2, value: 0, level: colors[(fieldLine >> 6) % colors.length] })
    updates.push({ time: start + 40, mask: 2, value: 2 })
  }
  for (const field of [0, 200_000]) {
    updates.push({ time: field, mask: 1, value: 0 })
    updates.push({ time: field + 3100, mask: 1, value: 1 })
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

const incompatible = {
  at: new Float64Array([0]),
  codes: new Uint8Array([OUTPUT.avgaRgb | 3]),
  levels: new Float32Array([0xffffff]),
}
const palCanvas = canvas()
const rejected = palDriver.drawFrame(palCanvas.context, [incompatible], NO_SOURCE, 'tv', 'color', 'avga-on-pal')
assert.equal(rejected?.vertical, false)
assert.match(rejected?.notes.join(' ') ?? '', /not a PAL or NTSC composite signal/)
