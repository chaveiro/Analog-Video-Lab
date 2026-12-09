/**
 * Regression test of the emulator and the drivers: firmware chains from the repository (their firmware.json images
 * on their board.json boards) run headless for a few frames; every board's snapshot (output timeline, audio controls,
 * CPU state) and everything the video driver makes of it (TV frames in every view, scope samples, positions, board
 * input voltages) is hashed and compared with `regression.json`.
 *
 *   npm test                  check
 *   npm run test:update       write a new baseline (after a reviewed, intended change)
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { audioDriverNamed } from '../src/drivers/audio/audioDrivers.ts'
import { mcuProfile } from '../src/emulator/mcu.ts'
import { parseIntelHex } from '../src/emulator/ihex.ts'
import { createBoard } from '../src/emulator/avrBoard.ts'
import { createLabRuntime, type RuntimeProgram } from '../src/runtime/labRuntime.ts'
import type { OutputTimeline } from '../src/drivers/board/outputTimeline.ts'
import { boardWiring } from '../src/lab/wiring.ts'
import { controlIndex } from '../src/drivers/keymap/keymapDriver.ts'
import type { CompositeVideoDriver, VideoStandardDriver } from '../src/drivers/video/videoDriver.ts'
import { compositeDriverFor, videoDriverFor } from '../src/drivers/video/videoDrivers.ts'
import { foreignSource, resampleForeign } from '../src/drivers/video/foreignSource.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const BASELINE = join(import.meta.dirname, 'regression.json')
const driver = videoDriverFor('pal')
const composite = driver.composite
if (!composite) throw new Error('The PAL driver has no composite signal model')

const json = (path: string) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'))
const START_PHASES = [123.45, 7.77, 61.3, 211.9, 33.1]

/** Program `id` of firmware `folder` on its board (on the board's standard), fed by the programs in `chain` (source
 *  side first); `views`: the lab's other standards (boards of several standards in one chain). */
function program(folder: string, id: string, chain: string[] = [], views: string[] = []): RuntimeProgram {
  const entry = json(`firmware/${folder}/firmware.json`).firmware.find((each: { id: string }) => each.id === id)
  if (!entry) throw new Error(`No program ${id} in firmware/${folder}/firmware.json`)
  const board = json(`hardware/${entry.board}/board.json`)
  const size = mcuProfile(entry.mcu)?.eepromBytes ?? 64
  const eeprom = new Array(size).fill(0xff)
  if (entry.eeprom) parseIntelHex(readFileSync(join(ROOT, 'firmware', folder, entry.eeprom), 'utf8')).bytes.slice(0, size).forEach((byte, index) => { eeprom[index] = byte })
  return {
    id, mcu: entry.mcu, clockHz: entry.clockHz, hex: readFileSync(join(ROOT, 'firmware', folder, entry.hex), 'utf8'), eeprom,
    wiring: boardWiring(board, audioDriverNamed(board.audioDriver)?.controls), inputStages: chain.length,
    startPhase: START_PHASES[chain.length], chain, videoDriver: board.videoDriver, views,
    ...(entry.keymap ? { keymap: Object.entries(entry.keymap as Record<string, string>).map(([port, control]) => ({ port: port[1], bit: Number(port[2]), control: controlIndex(control) })) } : {}),
  }
}

/** Chains and the frames they run before the snapshot (the Phasor demo is black for its first ~2 s); `presses`:
 *  virtual joystick controls held from a frame on (frame -> control bits). */
const SETS: { name: string; frames: number; programs: RuntimeProgram[]; standard?: string; presses?: Record<number, number> }[] = [
  { name: 'v41', frames: 40, programs: [program('v41-encoder+decoder', 'encoder'), program('v41-encoder+decoder', 'decoder', ['encoder'])] },
  { name: 'cv11', frames: 40, programs: [program('cv11-encoder+decoder', 'encoder'), program('cv11-encoder+decoder', 'decoder', ['encoder'])] },
  { name: 'overlay', frames: 20, programs: [program('overlay', 'overlay')] },
  { name: 'phasor', frames: 64, programs: [program('phasor', 'phasor-demo')] },
  { name: 'phasor-overlay', frames: 64, programs: [program('phasor', 'phasor-demo'), program('overlay', 'overlay', ['phasor-demo'])] },
  { name: 'avr-ntsc', frames: 12, programs: [program('avr-ntsc', 'avr-ntsc-palette')], standard: 'ntsc' },
  // The AVR TV Game's menu, Down pressed for 4 frames: Snake is selected.
  { name: 'avr-tv-game', frames: 70, programs: [program('avr-tv-game', 'avr-tv-game')], presses: { 60: 1 << controlIndex('down'), 64: 0 } },
]

/** Deterministic source picture: colour bars over gradients. */
function testPicture(width: number, height: number) {
  const picture = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const bar = Math.floor((x * 8) / width)
    picture.set([bar & 1 ? 230 : (x + y) & 255, bar & 2 ? 220 : (x * 3) & 255, bar & 4 ? 210 : (y * 2) & 255, 255], (y * width + x) * 4)
  }
  return picture
}
const pixels = testPicture(driver.rasterWidth, driver.rasterHeight)

// The receivers' roll and line drift are random and timed: seeded, on a fake clock.
let seed = 1
Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
let clock = 0
performance.now = () => (clock += 40)

const digest = (data: ArrayBufferView | string) =>
  createHash('sha1').update(typeof data === 'string' ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)).digest('hex').slice(0, 16)
const timelineDigest = (timeline: OutputTimeline) => digest(JSON.stringify([[...timeline.at], [...timeline.codes], [...timeline.levels],
  timeline.pair && Object.values(timeline.pair).map((values) => [...values]), timeline.clock, timeline.generator, timeline.seam,
  // Level waves (avr-ntsc) only where there are some: the other boards' digests stay as they were.
  ...(timeline.wave ? [Object.values(timeline.wave).map((values) => [...values])] : [])]))

function canvas(widthPx: number, heightPx: number) {
  let drawn: Uint8ClampedArray | null = null
  return {
    context: {
      canvas: { width: widthPx, height: heightPx },
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData: (image: { data: Uint8ClampedArray }) => { drawn = image.data },
    } as unknown as OffscreenCanvasRenderingContext2D,
    pixels: () => drawn ?? new Uint8ClampedArray(0),
  }
}

const result: Record<string, string> = {}
const palPixels = pixels
for (const set of SETS) {
  // The set's video standard (the boards' board.json `videoDriver`): PAL unless it says otherwise.
  const driver = videoDriverFor(set.standard ?? 'pal')
  const composite = driver.composite
  if (!composite) throw new Error(`The ${driver.name} driver has no composite signal model`)
  const pixels = set.standard ? testPicture(driver.rasterWidth, driver.rasterHeight) : palPixels
  const runtime = createLabRuntime(set.programs, driver)
  for (let quarter = 0; quarter < set.frames * 4; quarter++) {
    const press = quarter % 4 === 0 ? set.presses?.[quarter / 4] : undefined
    if (press !== undefined) runtime.setControls(press)
    runtime.step(driver.frameCycles / 4, { pixels, encoded: null })
  }
  const snapshot = runtime.snapshot()
  for (const each of set.programs) {
    const part = snapshot.boards[each.id]
    const prefix = `${set.name}/${each.id}`
    result[`${prefix}/board`] = digest(JSON.stringify([timelineDigest(part.timeline), part.audio && [[...part.audio.at], [...part.audio.values]],
      part.writes, part.cycles, part.valid, part.status]))
    const chain = [...each.chain, each.id].map((id) => snapshot.boards[id].timeline)
    // Every view, by both receivers of a signal a board generates (the model one keyed ' model'; other chains
    // ignore the decoding).
    for (const decoding of ['exact', 'model'] as const)
    for (const displayMode of ['tv', 'raw'] as const) for (const colorMode of ['color', 'bw'] as const) for (const [w, h] of [[driver.rasterWidth, driver.rasterHeight], [400, 300]]) {
      seed = 1
      clock = 0
      const target = canvas(w, h)
      // Twice: the second frame reuses the receivers' caches and state.
      const locks = [0, 1].map(() => JSON.stringify(driver.drawFrame(target.context, chain, { pixels, encoded: null }, displayMode, colorMode, prefix, decoding)))
      result[`${prefix}/frame ${displayMode} ${colorMode} ${w}${decoding === 'model' ? ' model' : ''}`] = `${digest(target.pixels())} ${locks.join(' ')}`
    }
    // The same chain on the standard encoder's source: the encoded frame through its stages, decoded.
    seed = 1
    clock = 0
    const palTarget = canvas(driver.rasterWidth, driver.rasterHeight)
    const palLock = JSON.stringify(driver.drawFrame(palTarget.context, chain, { pixels: null, encoded: composite.encode(pixels, 'color') }, 'tv', 'color', `${prefix}-pal`))
    result[`${prefix}/frame tv color 720 encoded source`] = `${digest(palTarget.pixels())} ${palLock}`
    let samples = ''
    for (let line = 1; line <= driver.lines; line += 3) for (let k = 0; k < 64; k++) {
      const s = composite.signalAt(chain, line, (k + 0.37) / 64, pixels, 'model')
      samples += `${s.zone}|${s.level}|${s.voltage.toFixed(6)}|${s.normalized.toFixed(6)}|${s.levelName ?? ''};`
    }
    result[`${prefix}/signalAt`] = digest(samples)
  }
  // A snapshot taken mid-frame (as the app takes them): the frame's seam on a picture line, where the older part
  // starts with the output in force one frame earlier.
  runtime.step(driver.frameCycles * 0.37, { pixels, encoded: null })
  const midFrame = runtime.snapshot()
  for (const each of set.programs) {
    const prefix = `${set.name}/${each.id}`
    const chain = [...each.chain, each.id].map((id) => midFrame.boards[id].timeline)
    for (const decoding of ['exact', 'model'] as const) {
      seed = 1
      clock = 0
      const target = canvas(driver.rasterWidth, driver.rasterHeight)
      const lock = JSON.stringify(driver.drawFrame(target.context, chain, { pixels, encoded: null }, 'tv', 'color', `${prefix}-mid`, decoding))
      result[`${prefix}/frame tv color 720 mid-frame snapshot${decoding === 'model' ? ' model' : ''}`] = `${digest(target.pixels())} ${timelineDigest(midFrame.boards[each.id].timeline)} ${lock}`
    }
  }
}

/** The video driver's own checks (no firmware): line zones and positions, board input voltages, the standard's
 *  encoder (frames, scope samples, the Source TV decoding them), its description. `prefix`: '' for PAL (the keys of
 *  the first baseline), e.g. 'ntsc/' for another standard. */
function driverChecks(driver: VideoStandardDriver, prefix: string) {
  const composite = driver.composite
  if (!composite) throw new Error(`The ${driver.name} driver has no composite signal model`)
  const pixels = testPicture(driver.rasterWidth, driver.rasterHeight)
  let positions = ''
  for (let line = 1; line <= driver.lines; line++) for (let k = 0; k < 32; k++) {
    const u = (k + 0.5) / 32
    positions += `${composite.lineZoneName(line, u)}|${composite.lineZone(u)}|${JSON.stringify(driver.rasterPosition(line, u))}|`
      + `${JSON.stringify(driver.screenPosition(line, u, 'tv'))}|${JSON.stringify(driver.screenPosition(line, u, 'raw'))};`
  }
  result[`${prefix}driver/names and positions`] = digest(positions)
  let inputs = ''
  let encodedInputs = ''
  const encoded = composite.encode(pixels, 'color')
  for (const codes of [[], [0], [1], [2], [3], [4], [5], [6], [3, 3], [4, 3], [3, 4], [5, 2], [0, 3, 1], [2, 2, 2]]) {
    const levels = codes.map((_, index) => 0.1 + 0.2 * index)
    for (let cycle = 0; cycle < driver.frameCycles; cycle += 997) {
      inputs += `${composite.inputVoltageAtCycle({ pixels, encoded: null }, cycle, codes, levels, codes.length).toFixed(6)};`
      encodedInputs += `${composite.inputVoltageAtCycle({ pixels: null, encoded }, cycle, codes, levels, codes.length).toFixed(6)};`
    }
  }
  result[`${prefix}driver/inputVoltageAtCycle`] = digest(inputs)

  // The standard's encoder: its frames, the scope's samples (equal to the frame's), the boards' inputs, the Source TV.
  for (const colorMode of ['color', 'bw'] as const) {
    const frame = composite.encode(pixels, colorMode)
    const samplesPerLine = frame.length / driver.lines
    result[`${prefix}encoder/${colorMode}/frame`] = digest(frame)
    let samples = ''
    for (let line = 1; line <= driver.lines; line += 3) for (let k = 0; k < 64; k++) {
      const u = (k + 0.37) / 64
      const s = composite.signalAt([], line, u, pixels, colorMode)
      if (s.voltage !== frame[(line - 1) * samplesPerLine + Math.floor(u * samplesPerLine)]) throw new Error(`encoder: signalAt differs from the frame at line ${line}, u ${u}`)
      samples += `${s.zone}|${s.level}|${s.voltage.toFixed(6)}|${s.levelName ?? ''};`
    }
    result[`${prefix}encoder/${colorMode}/signalAt`] = digest(samples)
    for (const displayMode of ['tv', 'raw'] as const) {
      seed = 1
      clock = 0
      const target = canvas(driver.rasterWidth, driver.rasterHeight)
      const lock = driver.drawFrame(target.context, [], { pixels: null, encoded: frame }, displayMode, 'color', `source-${colorMode}`)
      // The standard's own encoder on its own receiver: a TV view that does not hold is a broken standard.
      if (displayMode === 'tv' && !lock?.vertical) throw new Error(`${driver.name} Source TV (${colorMode}): no vertical hold on the encoder's frame`)
      result[`${prefix}encoder/${colorMode}/source tv ${displayMode}`] = `${digest(target.pixels())} ${JSON.stringify(lock)}`
    }
    // The same frame starting elsewhere (a repeating frame shows its second field first): the TV shows the same picture.
    const shift = 20 * samplesPerLine
    const rotated = new Float32Array(frame.length)
    rotated.set(frame.subarray(shift))
    rotated.set(frame.subarray(0, shift), frame.length - shift)
    const pictures = [frame, rotated].map((encoded, index) => {
      seed = 1
      clock = 0
      const target = canvas(driver.rasterWidth, driver.rasterHeight)
      driver.drawFrame(target.context, [], { pixels: null, encoded }, 'tv', 'color', `rotation-${colorMode}-${index}`)
      return digest(target.pixels())
    })
    if (pictures[0] !== pictures[1]) throw new Error(`${driver.name} Source TV (${colorMode}): a rotated frame decodes differently`)
  }
  result[`${prefix}encoder/inputVoltageAtCycle`] = digest(encodedInputs)
  result[`${prefix}driver/description`] = digest(JSON.stringify([driver.name, driver.formatLabel, driver.lines, driver.frameRate, driver.lineDurationUs,
    driver.cyclesPerSecond, driver.lineCycles, driver.frameCycles, driver.rasterWidth, driver.rasterHeight, driver.pixelAspect, composite.lineZones, composite.levels]))
}

driverChecks(driver, '')
driverChecks(videoDriverFor('ntsc'), 'ntsc/')

// Boards of two standards in one chain: the AVR NTSC board (the lab's standard, NTSC) feeding the overlay on the V41
// (PAL): each runs on its own standard, the PAL board gets the NTSC signal on its time axis, each screen draws its
// chain on its own standard (the other board's timeline through its view).
{
  const ntsc = videoDriverFor('ntsc')
  const programs = [program('avr-ntsc', 'avr-ntsc-palette', [], ['pal']), program('overlay', 'overlay', ['avr-ntsc-palette'], ['ntsc'])]
  const runtime = createLabRuntime(programs, ntsc)
  for (let quarter = 0; quarter < 12 * 4; quarter++) runtime.step(ntsc.frameCycles / 4, { pixels: null, encoded: null })
  const snapshot = runtime.snapshot()
  for (const each of programs) {
    const part = snapshot.boards[each.id]
    const views = Object.entries(part.views ?? {}).map(([name, timeline]) => `${name}:${timelineDigest(timeline)}`)
    result[`mixed/${each.id}/board`] = digest(JSON.stringify([timelineDigest(part.timeline), views, part.writes, part.cycles, part.valid, part.status]))
    const screen = videoDriverFor(each.videoDriver)
    const chain = [...each.chain, each.id].map((id) => snapshot.boards[id].views?.[each.videoDriver ?? ''] ?? snapshot.boards[id].timeline)
    for (const decoding of ['exact', 'model'] as const) {
      seed = 1
      clock = 0
      const target = canvas(screen.rasterWidth, screen.rasterHeight)
      const lock = JSON.stringify(screen.drawFrame(target.context, chain, { pixels: null, encoded: null }, 'tv', 'color', `mixed-${each.id}`, decoding))
      result[`mixed/${each.id}/frame tv color${decoding === 'model' ? ' model' : ''}`] = `${digest(target.pixels())} ${lock}`
    }
  }
}

// The Phasor demo in colour (its first colour scene, 13 s in), on a snapshot taken at the board's time and on one taken
// three quarter frames behind it, a frame wrap between them (as the app's board workers answer, behind the board):
// - the colour clock a snapshot reports is the board's own grid: the clock edge it gives (the first at or after the
//   frame's end) lies a whole number of clock periods from the other snapshot's (taken from the board's time across a
//   frame wrap, it was a fraction of a period off, and the PAL receiver's hues jumped from snapshot to snapshot);
// - both receivers show the same picture (band-limited level pairs, hold compensation, median clamp).
{
  const COLOUR_FRAMES = 325
  const MAX_MEAN_DIFFERENCE = 3
  const phasor = program('phasor', 'phasor-demo')
  const board = createBoard({ ...phasor, feeds: false }, driver)
  board.setSource({ pixels: null, encoded: null })
  const frame = driver.frameCycles
  const quarter = frame / 4
  const ends: number[] = []
  for (let step = 1; step <= COLOUR_FRAMES * 4; step++) {
    board.run(step * quarter, quarter)
    board.trim()
    ends.push(step * quarter)
  }
  const edges: number[] = []
  let period = 0
  for (const [name, at] of [['now', undefined], ['behind', ends[ends.length - 4]]] as const) {
    const { time, timeline } = board.snapshot(at, false, false)
    const { clock: colour, seam } = timeline
    if (!colour || seam === undefined) throw new Error(`phasor-colour/${name}: no colour clock or seam in the snapshot`)
    // The board runs on the lab's standard: its time axis is the lab's.
    const lead = (((colour.origin - seam) % frame) + frame) % frame
    if (lead >= colour.period * (1 + 1e-9)) throw new Error(`phasor-colour/${name}: the clock edge is ${(lead / colour.period).toFixed(4)} periods after the frame's end`)
    edges.push(time + lead)
    period = colour.period
    const pictures = (['exact', 'model'] as const).map((decoding) => {
      seed = 1
      clock = 0
      const target = canvas(driver.rasterWidth, driver.rasterHeight)
      const lock = JSON.stringify(driver.drawFrame(target.context, [timeline], { pixels: null, encoded: null }, 'tv', 'color', `phasor-colour-${name}`, decoding))
      result[`phasor-colour/${name}/frame tv color 720${decoding === 'model' ? ' model' : ''}`] = `${digest(target.pixels())} ${timelineDigest(timeline)} ${lock}`
      return target.pixels()
    })
    let difference = 0
    for (let index = 0; index < pictures[0].length; index++) if (index % 4 !== 3) difference += Math.abs(pictures[0][index] - pictures[1][index])
    const mean = difference / (pictures[0].length * 0.75)
    if (!(mean < MAX_MEAN_DIFFERENCE)) throw new Error(`phasor-colour/${name}: the exact and model receivers differ by ${mean.toFixed(2)} per channel on average`)
    console.log(`phasor-colour/${name}: exact vs model ${mean.toFixed(2)} per channel`)
  }
  const periods = (edges[0] - edges[1]) / period
  if (Math.abs(periods - Math.round(periods)) > 1e-4) throw new Error(`phasor-colour: the snapshots' clock grids are ${periods.toFixed(4)} periods apart, not a whole number`)
}

/** A source of another standard (the Source TV's encoder) at `to`'s boards: the resampled frame they and the TV
 *  screens take, the scope's samples (equal to it), and `to`'s TV showing it. */
function foreignChecks(from: CompositeVideoDriver, to: CompositeVideoDriver, prefix: string) {
  const pixels = testPicture(from.rasterWidth, from.rasterHeight)
  const source = foreignSource(from, to)
  const frame = resampleForeign(from.composite.encode(pixels, 'color'), source, to.composite.samplesPerFrame)
  result[`${prefix}frame`] = digest(frame)
  const samplesPerLine = frame.length / to.lines
  let samples = ''
  for (let line = 1; line <= to.lines; line += 7) for (let k = 0; k < 32; k++) {
    const u = (k + 0.37) / 32
    const s = to.composite.signalAt([], line, u, pixels, 'color', source)
    if (s.voltage !== frame[(line - 1) * samplesPerLine + Math.floor(u * samplesPerLine)]) throw new Error(`${prefix}: signalAt differs from the frame at line ${line}, u ${u}`)
    samples += `${s.zone}|${s.level}|${s.voltage.toFixed(6)}|${s.levelName ?? ''};`
  }
  result[`${prefix}signalAt`] = digest(samples)
  seed = 1
  clock = 0
  const target = canvas(to.rasterWidth, to.rasterHeight)
  const lock = to.drawFrame(target.context, [], { pixels: null, encoded: frame }, 'tv', 'color', `${prefix}tv`)
  result[`${prefix}tv`] = `${digest(target.pixels())} ${JSON.stringify(lock)}`
}
const [pal, ntsc] = [compositeDriverFor('pal'), compositeDriverFor('ntsc')]
if (!pal || !ntsc) throw new Error('PAL and NTSC are composite drivers')
foreignChecks(ntsc, pal, 'foreign/ntsc on pal/')
foreignChecks(pal, ntsc, 'foreign/pal on ntsc/')

if (process.argv.includes('--update')) {
  writeFileSync(BASELINE, `${JSON.stringify(result, null, 1)}\n`)
  console.log(`regression baseline written: ${Object.keys(result).length} values`)
} else {
  const baseline: Record<string, string> = JSON.parse(readFileSync(BASELINE, 'utf8'))
  const keys = [...new Set([...Object.keys(baseline), ...Object.keys(result)])]
  const changed = keys.filter((key) => baseline[key] !== result[key])
  for (const key of changed) console.log(`changed: ${key}\n  was ${baseline[key]}\n  now ${result[key]}`)
  console.log(changed.length ? `FAIL: ${changed.length} of ${keys.length} values changed` : `OK: ${keys.length} values`)
  process.exitCode = changed.length ? 1 : 0
}
