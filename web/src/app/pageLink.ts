import type { BoardOverrides, ChainLink } from '../lab/labConfig'
import { firmwareEntry } from '../lab/manifests'
import type { PanelView } from '../panels/VideoPanel'

/**
 * Page link: the lab's set-up after the `#` of the address (changing it does not ask the server for another page),
 * read once when the page opens, and the ☰ "Copy link" that writes the current set-up there. A page opened from such
 * a link ("link mode") reads nothing from this browser's memory and writes nothing to it: what the link does not
 * say takes the app's defaults.
 *
 * - `firmware=<folder>[,<folder>...]`: the firmware, or a chain (each chained after the one before); it loads and
 *   starts at once. The parameters turn '+' into a space, folder names have none: `v41-encoder+decoder` works as is.
 * - `boards=<link>:<program>:<board>,...`: board choices (link = position in the chain, from 0).
 * - `order=<program id>,...`: the programs left in the chain after dragging TV screens or closing them with their ×,
 *   in screen order (one linear chain: each fed by the one on its left); without it, as the firmware wires them.
 * - `open=<panel>,...`: firmware, emulator (mcu), scope, source, documentation (docs), about; `all` = the first four;
 *   `none`. Without it a firmware link shows only its TV screens, any other link every panel.
 * - `closed=<program id>,...`: TV screens hidden with their toolbar TV button.
 * - `source=<url>`: the source link (a preset or a typed link; local files cannot be shared).
 * - `view=<program id>:<tv|raw>-<color|bw>[-exact],...`: TV views other than TV / Color / Model (`-exact`: a signal
 *   a board generates decoded by the standard's exact receiver).
 * - `audio=<source|program id|none>`: the panel heard.
 * - `layout=<section>,...`: the order of the page panels (firmware, emulator, videos, scope).
 * - `fps=<n>`: the UI refresh rate (50 / 59.94 / 60: the standard's field rate, 25 / 29.97 / 30: its frame rate, or
 *   15, 10, 5, 1; read only: Copy link leaves it out, the page opens at the default rate).
 */

export type SectionId = 'videos' | 'firmware' | 'emulator' | 'scope'
export const DEFAULT_SECTION_ORDER: SectionId[] = ['firmware', 'emulator', 'videos', 'scope']
const SECTIONS = new Set<string>(DEFAULT_SECTION_ORDER)
const PARAMETERS = ['firmware', 'boards', 'order', 'open', 'closed', 'source', 'view', 'audio', 'layout', 'fps']
const OPEN_ALIASES: Record<string, string[]> = {
  all: ['firmware', 'emulator', 'scope', 'source'],
  mcu: ['emulator'],
  docs: ['documentation'],
}

const params = new URLSearchParams(window.location.hash.replace(/^#/, ''))
const list = (name: string) => params.get(name)?.split(',').map((item) => item.trim()).filter(Boolean) ?? null

/** A page link with at least one set-up parameter: storage is neither read nor written. */
export const LINK_MODE = PARAMETERS.some((name) => params.has(name))

/** Folder(s) the link names (the raw text, for messages), and those folders when they all exist. */
export const LINK_REQUEST = params.get('firmware')?.trim().replaceAll(' ', '+') || null
export const LINK_FOLDERS = LINK_REQUEST?.split(',').map((folder) => folder.trim()).filter(Boolean) ?? []
export const LINK_FIRMWARE = LINK_FOLDERS.length > 0 && LINK_FOLDERS.every((folder) => firmwareEntry(folder)) ? LINK_FOLDERS.join(',') : null

/** Board choices per link of the chain. */
export const LINK_BOARDS: BoardOverrides[] = LINK_FOLDERS.map(() => ({}))
for (const item of list('boards') ?? []) {
  const [link, program, board] = item.split(':')
  const index = Number(link)
  if (program && board && LINK_BOARDS[index]) LINK_BOARDS[index][program] = board
}
export const LINK_CHAIN: ChainLink[] = LINK_FOLDERS.map((folder, index) => ({ folder, boards: LINK_BOARDS[index] }))
export const LINK_ORDER = list('order')

const open = list('open')
/** Panels the link opens (null: the link does not say). */
export const LINK_OPEN = open && new Set(open.map((name) => name.toLowerCase()).flatMap((name) => OPEN_ALIASES[name] ?? [name]))
/** Initially shown: as the link says; a firmware link without `open` shows only the TV screens; otherwise shown. */
export const linkShows = (panel: string) => LINK_OPEN ? LINK_OPEN.has(panel) : !LINK_FIRMWARE

export const LINK_CLOSED = new Set(list('closed') ?? [])
export const LINK_SOURCE = params.get('source') || null
export const LINK_VIEWS: Record<string, PanelView> = Object.fromEntries((list('view') ?? []).flatMap((item) => {
  const [id, view] = item.split(':')
  const [displayMode, colorMode, decoding] = (view ?? '').split('-')
  return id && (displayMode === 'tv' || displayMode === 'raw') && (colorMode === 'color' || colorMode === 'bw')
    ? [[id, { displayMode, colorMode, decoding: decoding === 'exact' ? 'exact' : 'model' } satisfies PanelView]] : []
}))
export const LINK_AUDIO = params.get('audio') || null
const layout = (list('layout') ?? []).filter((section): section is SectionId => SECTIONS.has(section))
export const LINK_LAYOUT: SectionId[] | null = layout.length
  ? [...new Set([...layout, ...DEFAULT_SECTION_ORDER])] : null
const fps = Number(params.get('fps'))
export const LINK_FPS = params.has('fps') && Number.isFinite(fps) ? fps : null

/** The current set-up as a page link (see above). */
export function pageLink(setup: {
  links: readonly ChainLink[]
  order: readonly string[] | null
  open: string[]
  closed: string[]
  source: string
  views: Record<string, PanelView>
  audio: string | null
  layout: readonly SectionId[]
}): string {
  const out = new URLSearchParams()
  if (setup.links.length) out.set('firmware', setup.links.map((link) => link.folder).join(','))
  const boards = setup.links.flatMap((link, index) => Object.entries(link.boards).map(([program, board]) => `${index}:${program}:${board}`))
  if (boards.length) out.set('boards', boards.join(','))
  if (setup.order) out.set('order', setup.order.join(','))
  out.set('open', setup.open.length ? setup.open.join(',') : 'none')
  if (setup.closed.length) out.set('closed', setup.closed.join(','))
  if (setup.source && !setup.source.startsWith('blob:')) out.set('source', setup.source)
  const views = Object.entries(setup.views).filter(([, view]) => view.displayMode !== 'tv' || view.colorMode !== 'color' || view.decoding !== 'model')
  if (views.length) {
    out.set('view', views.map(([id, view]) => `${id}:${view.displayMode}-${view.colorMode}${view.decoding === 'exact' ? '-exact' : ''}`).join(','))
  }
  if (setup.audio) out.set('audio', setup.audio)
  out.set('layout', setup.layout.join(','))
  // Commas and colons stay readable; folder names keep their '+' escaped (%2B), as the parameters need.
  const text = out.toString().replaceAll('%2C', ',').replaceAll('%3A', ':')
  return `${window.location.origin}${window.location.pathname}#${text}`
}
