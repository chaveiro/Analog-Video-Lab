/**
 * Board and firmware manifests of the repository (hardware/<board>/board.json, firmware/<folder>/firmware.json),
 * found at build time, so a new board or firmware folder appears with no code change. Flash / EEPROM images are
 * read from the paths each firmware.json gives, relative to its folder, and loaded only when needed.
 */

/** hardware/board.schema.json (`ohms`: the pin's series resistor into the video output, for resistor-summing board
 *  drivers) */
export type BoardPin = { pin: number; port: string; signal: string; dir: 'in' | 'out' | 'clock'; description: string; ohms?: number }
/** A board DC level on a mux input: port signals (least significant first) select one of `volts`. */
export type BoardDac = { bits: string[]; volts: number[] }
export type BoardMuxInput = { channel: string; code: number; signal: string; description: string; dac?: BoardDac }
export type BoardManifest = {
  id: string
  name: string
  description: string
  /** Drivers that model the board's output stage (`boardDriver`: mux-4051, dac-phasor), its video path and
   *  standard, its audio path (`none`: no audio) and its buttons (`keymapDriver`, default `none`: no buttons). */
  boardDriver: string
  videoDriver: string
  audioDriver: string
  keymapDriver?: string
  video?: { input: string; output: string }
  audio?: { input: string; output: string }
  pins: BoardPin[]
  mux?: { part: string; select: string[]; inputs: BoardMuxInput[] }
}

/** firmware/firmware.schema.json */
export type FirmwareProgram = {
  id: string
  name: string
  board: string
  input: string
  output: string
  outputName?: string
  mcu: string
  clockHz: number
  pins: Record<string, string>
  /** Ports -> virtual joystick control that presses the button there (up, down, left, right, a, b, start, select). */
  keymap?: Record<string, string>
  /** Control -> key (`KeyboardEvent.code`) replacing its default one. */
  keys?: Record<string, string>
  asm?: string
  hex: string
  eeprom?: string | null
}
export type FirmwareManifest = { name: string; description: string; firmware: FirmwareProgram[] }
/** A firmware folder: `folder` is its name under firmware/. */
export type FirmwareEntry = { folder: string; path: string; manifest: FirmwareManifest }

/** Folder name of a glob key: '../../../hardware/v41/board.json' -> 'v41'. */
const folderOf = (key: string) => key.split('/').at(-2) ?? key
const naturalOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

const BOARD_FILES = import.meta.glob<BoardManifest>('../../../hardware/*/board.json', { import: 'default', eager: true })
const FIRMWARE_FILES = import.meta.glob<FirmwareManifest>('../../../firmware/*/firmware.json', { import: 'default', eager: true })
/** Flash and EEPROM images (anywhere in a firmware folder, e.g. firmware/phasor/firmware/flash.hex), loaded on
 *  demand (one small chunk each). */
const IMAGE_FILES = import.meta.glob<string>('../../../firmware/*/**/*.{hex,eep}', { query: '?raw', import: 'default' })

/** Boards by id (the folder name), sorted by name. */
export const BOARDS: ReadonlyMap<string, BoardManifest> = new Map(Object.entries(BOARD_FILES)
  .map(([key, manifest]) => [folderOf(key), manifest] as const)
  .sort(([, a], [, b]) => naturalOrder(a.name, b.name)))

/** Firmware folders, sorted by name. */
export const FIRMWARE: readonly FirmwareEntry[] = Object.entries(FIRMWARE_FILES)
  .map(([key, manifest]) => ({ folder: folderOf(key), path: `firmware/${folderOf(key)}`, manifest }))
  .sort((a, b) => naturalOrder(a.manifest.name, b.manifest.name))

/** Firmware loaded when nothing else was chosen: the original V41 encoder + decoder. */
export const DEFAULT_FIRMWARE = FIRMWARE.find((entry) => entry.folder === 'v41-encoder+decoder')?.folder ?? FIRMWARE[0]?.folder ?? ''

export const firmwareEntry = (folder: string) => FIRMWARE.find((entry) => entry.folder === folder)

/** Text of a firmware image (`file` relative to the firmware folder, as in firmware.json). */
export async function readFirmwareFile(folder: string, file: string): Promise<string> {
  const load = IMAGE_FILES[`../../../firmware/${folder}/${file}`]
  if (!load) throw new Error(`firmware/${folder}/${file} is not in the build`)
  return load()
}
