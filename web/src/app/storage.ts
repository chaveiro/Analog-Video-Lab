import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { SOURCE } from '../lab/labConfig'
import { LINK_AUDIO, LINK_MODE } from './pageLink'

/**
 * What the page remembers in this browser's local storage (a page opened from a link reads and writes none of it):
 * the ☰ menu settings, the source link loaded last, the panels heard. The firmware chosen last is `lab/firmwareStore.ts`.
 */

/** An on/off setting remembered in local storage (on unless stored as 'off'). Opened from a page link: `initial`
 *  (default on), and nothing read or written. */
export function useStoredFlag(key: string, initial = true): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [on, setOn] = useState(() => {
    if (LINK_MODE) return initial
    try { return localStorage.getItem(key) !== 'off' } catch { return true }
  })
  useEffect(() => {
    if (LINK_MODE) return
    try { localStorage.setItem(key, on ? 'on' : 'off') } catch { /* storage unavailable */ }
  }, [key, on])
  return [on, setOn]
}

/** Last source link loaded in this browser (preset or typed; files cannot be reopened, so they are not kept). */
const SOURCE_KEY = 'analog-video-lab:source'
export const storedSource = (): string | null => {
  if (LINK_MODE) return null
  try { return localStorage.getItem(SOURCE_KEY) } catch { return null }
}
export const storeSource = (url: string) => {
  if (LINK_MODE) return
  try { localStorage.setItem(SOURCE_KEY, url) } catch { /* storage unavailable */ }
}

/** Which panels are heard (panel id → on) and for which firmware (`LabConfig.entry.folder`, a chain's folders joined;
 *  `*` = whichever loads first: a page link's choice). Remembered in this browser so a reload starts with the same
 *  sound; another firmware starts from its defaults (a choice made for one, e.g. the Source TV heard with V41, would
 *  otherwise add a second heard panel to another, e.g. the Phasor's music). */
export type Audible = { readonly firmware: string | null; readonly audible: Record<string, boolean> }
const AUDIBLE_KEY = 'analog-video-lab:audible'
export const storedAudible = (): Audible => {
  if (LINK_MODE) return { firmware: '*', audible: LINK_AUDIO ? { [SOURCE]: LINK_AUDIO === SOURCE, [LINK_AUDIO]: LINK_AUDIO !== 'none' } : {} }
  try {
    const value = JSON.parse(localStorage.getItem(AUDIBLE_KEY) ?? '{}') as Partial<Audible> | null
    // Older entries (a plain panel map, no firmware) are dropped.
    return typeof value?.firmware === 'string' && value.audible && typeof value.audible === 'object'
      ? { firmware: value.firmware, audible: value.audible }
      : { firmware: null, audible: {} }
  } catch { return { firmware: null, audible: {} } }
}
export const storeAudible = (value: Audible) => {
  if (LINK_MODE || value.firmware === null) return
  try { localStorage.setItem(AUDIBLE_KEY, JSON.stringify(value)) } catch { /* storage unavailable */ }
}
