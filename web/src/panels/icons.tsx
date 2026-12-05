/**
 * The app's icons: inline SVG drawn in `currentColor` (the button's or heading's text colour), sized by CSS through
 * their class (each has a default class; `className` replaces it, e.g. `panel-icon` in panel headings).
 */

type IconProps = { className?: string }

/** A small TV set (antenna, screen): the Source TV and the TV screens (toolbar buttons, panel headings). */
export function TvIcon({ className = 'tv-icon' }: IconProps) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
    <path d="M8 2.5l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    <rect x="2.5" y="6.5" width="19" height="13.5" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
    <rect x="5.5" y="9.5" width="13" height="7.5" rx="1" fill="currentColor" opacity="0.35" />
  </svg>
}

/**
 * A chip (an MCU) with its pins, and inside: an upload arrow (`load`: a firmware loaded into it) or a play symbol
 * (`run`: the MCU running it, the emulator). `chain`: an arrow on its left first (loaded next in the chain).
 */
export function ChipIcon({ mark, chain = false, className = 'chip-icon' }: IconProps & { mark: 'load' | 'run'; chain?: boolean }) {
  return <svg className={className} viewBox={chain ? '0 0 23 16' : '0 0 16 16'} aria-hidden="true" fill="none" stroke="currentColor"
    strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    {chain && <path d="M1.5 8h6M5.3 5.8l2.2 2.2-2.2 2.2" />}
    <g transform={chain ? 'translate(7 0)' : undefined}>
      <rect x="3" y="3.5" width="10" height="9" rx="1.2" />
      <path d="M5.5 1v2.5M8 1v2.5M10.5 1v2.5M5.5 12.5V15M8 12.5V15M10.5 12.5V15" />
      {mark === 'load'
        ? <path d="M8 10.5V5.8M6.1 7.7L8 5.8l1.9 1.9" />
        : <path d="M6.5 5.4l4 2.6-4 2.6z" fill="currentColor" />}
    </g>
  </svg>
}

/** An oscilloscope screen with a trace: the Scope. */
export function ScopeIcon({ className = 'scope-icon' }: IconProps) {
  return <svg className={className} viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4"
    strokeLinecap="round" strokeLinejoin="round">
    <rect x="1" y="2" width="14" height="12" rx="1.5" />
    <path d="M3 10h2l1-5 2 7 1.5-4.5H13" />
  </svg>
}

/** A page with lines of text: the Documentation. */
export function DocumentIcon({ className = 'document-icon' }: IconProps) {
  return <svg className={className} viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4"
    strokeLinecap="round" strokeLinejoin="round">
    <path d="M3.5 1.5h6l3 3v10h-9z" />
    <path d="M9.5 1.5v3h3M5.5 7.5h5M5.5 10h5M5.5 12.5h3" />
  </svg>
}

/** An "i" in a circle: About. */
export function InfoIcon({ className = 'info-icon' }: IconProps) {
  return <svg className={className} viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4"
    strokeLinecap="round">
    <circle cx="8" cy="8" r="6.5" />
    <path d="M8 7.2v4.3M8 4.6v.1" />
  </svg>
}

/** The toolbar's run button: load a firmware (a folder), start the emulation, reset it. */
export function RunIcon({ action, className = 'run-icon' }: IconProps & { action: 'load' | 'start' | 'reset' }) {
  return <svg className={className} viewBox="0 0 14 14" aria-hidden="true">
    {action === 'load' && <path d="M0.5 2h5l1.5 1.5h6.5v9h-13z" fill="currentColor" />}
    {action === 'start' && <path d="M3.5 1.5l8.5 5.5-8.5 5.5z" fill="currentColor" />}
    {action === 'reset' && <path d="M11.5 7a4.5 4.5 0 1 1-1.4-3.25M10.5 1v3h-3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />}
  </svg>
}

/** Play (paused: the action that runs) or pause (running: the action that pauses), filled. */
export function PlayPauseIcon({ running, className }: IconProps & { running: boolean }) {
  return <svg className={className} viewBox="0 0 12 12" aria-hidden="true">
    {running ? <path d="M2.5 1.5h2.5v9H2.5zM7 1.5h2.5v9H7z" /> : <path d="M3 1.5l7 4.5-7 4.5z" />}
  </svg>
}

/** Warning sign: a TV's signal has a problem (its colour says which). */
export function WarningIcon({ className = 'warning-icon' }: IconProps) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 3L22 20H2z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    <path d="M12 9.5v5M12 17v.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
}

/** An arrow going into a screen: select the source (a preset, a link, a file). */
export function SourceIcon({ className = 'source-icon' }: IconProps) {
  return <svg className={className} viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4"
    strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 3h7.5a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6" />
    <path d="M1.5 8h8M7 5.5L9.5 8 7 10.5" />
  </svg>
}

/** A speaker with sound waves: sound. */
export function SoundIcon({ className = 'sound-icon' }: IconProps) {
  return <svg className={className} viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4"
    strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 6h2.5L8 3v10L4.5 10H2z" fill="currentColor" />
    <path d="M10.5 5.5a3.5 3.5 0 0 1 0 5M12.5 3.5a6.3 6.3 0 0 1 0 9" />
  </svg>
}

/** Two chain links: a link (to this set-up). */
export function LinkIcon({ className = 'link-icon' }: IconProps) {
  return <svg className={className} viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round">
    <path d="M6.5 9.5l3-3M7.2 4.3l1.3-1.3a2.6 2.6 0 0 1 3.7 3.7l-1.3 1.3M8.8 11.7l-1.3 1.3a2.6 2.6 0 0 1-3.7-3.7l1.3-1.3" />
  </svg>
}
