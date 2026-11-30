import type { HTMLAttributes } from 'react'

/** What App gives every movable page panel: drop zone on its section, drag handle on its header, close. */
export type PanelChrome = {
  sectionProps: HTMLAttributes<HTMLElement>
  headerProps: HTMLAttributes<HTMLElement>
  onClose: () => void
}
