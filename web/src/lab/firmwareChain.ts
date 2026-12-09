import { firmwareEntry, type FirmwareEntry } from './manifests'
import { NO_INPUT, SOURCE, resolveLab, tvNumber, type BoardOverrides, type ChainLink, type ChainedProgram, type LabConfig } from './labConfig'

/** Firmware chains: several firmware folders loaded one after the other as one firmware, and the TV order. */

/**
 * Firmware chained one after the other (the first loaded, the others with "Add to chain"), as one firmware: each
 * chained one gets the next TV screens (its tvN shifted past the screens used so far), its `source` input becomes
 * the last screen of the chain so far (the highest TV), its other inputs follow the renumbering, and a program id
 * already used gets a number (encoder-2, title "Encoded 2"). Board choices are carried over to the new ids.
 */
export function chainEntry(links: readonly ChainLink[]): { entry: FirmwareEntry; overrides: BoardOverrides } | { error: string } {
  const programs: ChainedProgram[] = []
  const overrides: BoardOverrides = {}
  const names: string[] = []
  /** Screen number of a tvN name whatever the limit (resolveLab reports screens past it). */
  const screen = (name: string) => /^tv\d+$/.test(name) ? Number(name.slice(2)) : 0
  let first: FirmwareEntry | undefined
  for (const [index, link] of links.entries()) {
    const entry = firmwareEntry(link.folder)
    if (!entry) return { error: `Firmware ${link.folder} not found` }
    first ??= entry
    names.push(entry.manifest.name)
    const used = Math.max(0, ...programs.map((program) => screen(program.output)))
    const ids = new Set(programs.map((program) => program.id))
    // Copy number of this folder in the chain (2 for its second time, ...).
    const copy = links.slice(0, index + 1).filter((each) => each.folder === link.folder).length
    const renamed = new Map<string, { id: string; number: number | null }>()
    for (const program of entry.manifest.firmware) {
      if (!ids.has(program.id)) {
        renamed.set(program.id, { id: program.id, number: null })
        continue
      }
      let number = Math.max(2, copy)
      while (ids.has(`${program.id}-${number}`)) number++
      renamed.set(program.id, { id: `${program.id}-${number}`, number })
    }
    const shiftTv = (name: string) => screen(name) ? `tv${screen(name) + used}` : name
    for (const program of entry.manifest.firmware) {
      const { id, number } = renamed.get(program.id) ?? { id: program.id, number: null }
      const suffix = number === null ? '' : ` ${number}`
      const input = index === 0 ? program.input
        : program.input === SOURCE ? (used > 0 ? `tv${used}` : SOURCE)
          : program.input === NO_INPUT ? NO_INPUT
            : screen(program.input) ? shiftTv(program.input)
              : renamed.get(program.input)?.id ?? program.input
      programs.push({
        ...program,
        id,
        name: program.name + suffix,
        outputName: program.outputName === undefined ? undefined : program.outputName + suffix,
        input,
        output: index === 0 ? program.output : shiftTv(program.output),
        folder: link.folder,
      })
      const board = link.boards[program.id]
      if (board) overrides[id] = board
    }
  }
  if (!first) return { error: 'No firmware' }
  return {
    entry: {
      folder: links.map((link) => link.folder).join(','),
      path: first.path,
      manifest: { name: names.join(' → '), description: first.manifest.description, firmware: programs },
    },
    overrides,
  }
}

/**
 * The programs of `order` (program ids, in this order; the others are out of the chain): one linear chain, each
 * program on the next screen (tv1, tv2, ...) and fed by the screen on its left (the first one by the source); a
 * program with no video input (`none`, e.g. the Phasor) keeps none.
 */
export function linearOrder(entry: FirmwareEntry, order: readonly string[]): FirmwareEntry {
  const listed = order.flatMap((id) => entry.manifest.firmware.filter((program) => program.id === id))
  const firmware = listed.map((program, index) => ({
    ...program,
    input: program.input === NO_INPUT ? NO_INPUT : index === 0 ? SOURCE : `tv${index}`,
    output: `tv${index + 1}`,
  }))
  return { ...entry, manifest: { ...entry.manifest, firmware } }
}

/** The chained firmware as arranged by dragging TV screens and their ×: `order` lists the programs left in the
 *  chain, in screen order (one linear chain, see `linearOrder`); null: as the firmware wires them. */
export function arrangeChain(entry: FirmwareEntry, order: readonly string[] | null): FirmwareEntry {
  return order ? linearOrder(entry, order) : entry
}

/** `order` (see `arrangeChain`) after chaining another firmware: the last of `links` adds its programs after it,
 *  in their screen order. */
export function orderWithLastLink(order: readonly string[] | null, links: readonly ChainLink[]): string[] | null {
  if (!order) return null
  const chained = chainEntry(links)
  if ('error' in chained) return [...order]
  const added = firmwareEntry(links[links.length - 1].folder)?.manifest.firmware.length ?? 0
  const programs = added ? chained.entry.manifest.firmware.slice(-added) : []
  return [...order, ...programs.sort((a, b) => tvNumber(a.output) - tvNumber(b.output)).map((program) => program.id)]
}

/** Resolve a chain of firmware folders (one folder: that firmware), arranged by `order` if any, and check it; null
 *  if a folder is missing. */
export function resolveChain(links: readonly ChainLink[], order: readonly string[] | null = null): LabConfig | null {
  const chained = chainEntry(links)
  if ('error' in chained) return null
  return resolveLab(arrangeChain(chained.entry, order), chained.overrides)
}
