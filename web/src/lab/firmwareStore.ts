import type { BoardOverrides, ChainLink } from './labConfig'

/**
 * The firmware chosen last (and the firmware chained after it, and its TV screens as moved or closed), remembered in
 * this browser; `NO_FIRMWARE` once its last TV screen unloaded it (the page then opens without firmware). A store that
 * is not `enabled` (a page opened from a link) reads nothing and writes nothing.
 */
const STORAGE_KEY = 'analog-video-lab:firmware'
export type StoredFirmware = { folder: string; boards: BoardOverrides; chain: ChainLink[]; order: string[] | null }
export const NO_FIRMWARE = 'none'

export type FirmwareStore = {
  read(): StoredFirmware | typeof NO_FIRMWARE | null
  write(value: StoredFirmware | typeof NO_FIRMWARE): void
  /** Remember a chain of firmware folders and its TV order. */
  writeChain(links: readonly ChainLink[], order: string[] | null): void
}

export function createFirmwareStore(enabled: boolean): FirmwareStore {
  const write = (value: StoredFirmware | typeof NO_FIRMWARE) => {
    if (!enabled) return
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value === NO_FIRMWARE ? { folder: NO_FIRMWARE } : value)) } catch { /* storage unavailable */ }
  }
  return {
    read() {
      if (!enabled) return null
      try {
        const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<StoredFirmware> | null
        if (value?.folder === NO_FIRMWARE) return NO_FIRMWARE
        if (!value || typeof value.folder !== 'string') return null
        const chain = Array.isArray(value.chain) ? value.chain.filter((link) => typeof link?.folder === 'string').map((link) => ({ folder: link.folder, boards: link.boards ?? {} })) : []
        const order = Array.isArray(value.order) && value.order.every((id) => typeof id === 'string') ? value.order : null
        return { folder: value.folder, boards: value.boards ?? {}, chain, order }
      } catch {
        return null
      }
    },
    write,
    writeChain: (links, order) => write({ folder: links[0].folder, boards: links[0].boards, chain: links.slice(1), order }),
  }
}

/** The stored firmware as a chain: the folder first, then the chained ones. */
export const storedChain = (stored: StoredFirmware): ChainLink[] => [{ folder: stored.folder, boards: stored.boards }, ...stored.chain]
