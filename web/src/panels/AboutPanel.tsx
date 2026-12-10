import { useEffect, useRef, useState } from 'react'
import { InfoIcon, TvIcon } from './icons'
import { PanelBar, PanelHeading } from './PanelHeading'

/**
 * About: the logo's PAL line dancing (sync jitters, burst phase drifts, picture edges soften), and the credits from
 * the READMEs scrolling upwards in green. Opened from the ☰ menu or the top-left logo as a full-height panel over
 * the page.
 */

/**
 * The favicon's PAL line in poses with the same path commands, so SVG can morph them: the front porch and sync tip
 * move left / right, the colour burst keeps its place but its peaks drift the same way (a small phase change), and the visible picture
 * is three half-sine arches of random widths and levels between black (y 27) and white (y 11), so it changes like
 * a moving picture. Each arch is `L start C … end`: in the first pose (the favicon) the arches are flat and the
 * `L`s are its step edges.
 */
const LINE_POSES = [
  'M7 27H12V35H17V27H20L21.5 24L23 30L24.5 24L26 27H27L27 15C28.7 15 30.3 15 32 15L32 23C33.3 23 34.7 23 36 23L36 19C37.3 19 38.7 19 40 19',
  'M7 27H11.2V35H16.2V27H20L21.2 24L22.7 30L24.2 24L26 27H27L27 22.5C28 15.3 29 14.2 30 19L30 19C32.3 10.5 34.7 12 37 23.5L37 23.5C38 13.2 39 12.8 40 22.5',
  'M7 27H10.8V35H15.8V27H20L21.1 24L22.6 30L24.1 24L26 27H27L27 25C28.5 15.5 30 15.3 31.5 24.5L31.5 24.5C33 13.3 34.5 11.5 36 19L36 19C37.3 16.5 38.7 17.3 40 21.5',
  'M7 27H12V35H17V27H20L21.5 24L23 30L24.5 24L26 27H27L27 26.5C28.7 14.5 30.3 13.8 32 24.5L32 24.5C33.2 13 34.3 10.8 35.5 18L35.5 18C37 10.8 38.5 12.3 40 22.5',
  'M7 27H13.2V35H18.2V27H20L21.9 24L23.4 30L24.9 24L26 27H27L27 26.5C28.5 18.5 30 16.5 31.5 20.5L31.5 20.5C33.2 16.3 34.8 16.2 36.5 20L36.5 20C37.7 16.3 38.8 18 40 25',
  'M7 27H12.8V35H17.8V27H20L21.8 24L23.3 30L24.8 24L26 27H27L27 26.5C28.5 21.7 30 20.2 31.5 22L31.5 22C32.7 17.2 33.8 17.7 35 23.5L35 23.5C36.7 16 38.3 16.5 40 25',
]

/** Dance period (all poses), normal and while hovered, in seconds. */
const DANCE_S = { normal: 2.4, fast: 0.6 } as const

/**
 * The logo with its PAL line dancing. Hovering makes it dance fast; `still` keeps it at rest until hovered
 * (the top-left logo of the page).
 */
export function DancingLogo({ className = 'credits-logo', still = false, label = 'Analog Video Lab logo: a dancing PAL line' }: {
  className?: string
  still?: boolean
  label?: string
}) {
  const [hovered, setHovered] = useState(false)
  const morph = hovered ? DANCE_S.fast : DANCE_S.normal
  return <svg className={className} viewBox="0 0 48 48" role="img" aria-label={label}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
    <rect x="2" y="2" width="44" height="44" rx="9" fill="#0d1319" stroke="#50e3c2" strokeWidth="2.5" />
    {/* Keyed by speed: the animation restarts with the new period. */}
    <path key={still && !hovered ? 'still' : morph} d={LINE_POSES[0]} fill="none" stroke="#50e3c2" strokeWidth="1.95" strokeLinejoin="round" strokeLinecap="round">
      {(!still || hovered) && <animate attributeName="d" dur={`${morph}s`} repeatCount="indefinite" values={[...LINE_POSES, LINE_POSES[0]].join(';')} />}
    </path>
  </svg>
}

/** Scrolling credits: [kind, text]; `h` = heading, `p` = paragraph (wraps to the box width), `a` = link
 *  (https://text, new tab), `s` = spacer. */
const CREDITS: readonly (readonly ['h' | 'p' | 'a' | 's', string])[] = [
  ['h', 'ANALOG VIDEO LABORATORY'],
  ['p', 'A Video laboratory for analog video (CVBS), generates a simulated analog video signal from any source and applies it to ATMEL / Microchip microcontrolers emulator running on simulated physical electronic boards, in real time, while processing the video signal as a real analogic TV. Allow to chain  TV signals to different running emulated devices, for real analog video encoder -> decoder experience.'],
  ['s', ''],
  ['h', 'THE V41 BOX'],
  ['p', 'Atmel AT90S1200 (2003) · 4051 analog multiplexer · 4066 analog switches · 10 MHz crystal pulled to line sync. Known in Portugal as Processador de Vídeo Multifunções, Dejav and "Box TVRabo", from about 1997 to 2007, for TV Cabo. It watched the line sync and re-inverted the video and colour burst that the operator had inverted; data lines 5 and 317 told it which parts to flip. Designed by Gremlins.'],
  ['s', ''],
  ['h', 'V5 AND V6'],
  ['p', 'Multiplat AV processor (2006): V41-compatible redesigns for Cabovisão and TV Cabo, with audio switching added, since Cabovisão scrambled the audio as well. Designed by Casainho. The V41 firmware runs on them unchanged.'],
  ['s', ''],
  ['h', 'THE CV11 BOX'],
  ['p', 'CV11 (2005), for Cabovisão: AT90S1200 · 4051 · fixed 10 MHz crystal. Its coded signal had inverted picture lines and a second group of broad pulses 16 lines after the field sync; the decoder re-inverted the picture, rebuilt the vertical sync and flipped the audio spectrum back by switching between a normal and an inverted copy every half line. Designed by Gremlins (not confirmed).'],
  ['s', ''],
  ['h', 'ORIGINAL DECODER FIRMWARE'],
  ['p', 'V41: author is Luis, known as "Gremlins" in the forums (2002–2006), kept its schema and pcb layout, preserved with his original Portuguese comments. CV11: probably also by Gremlins (not confirmed), kept its schema, pcb layout and compiled hex image, with a commented source reconstructed from it that assembles to the same bytes. V5/V6: Designed by Casainho, kept its schema and pcb, no firmware available.'],
  ['s', ''],
  ['h', 'PHASOR'],
  ['p', 'Linus Åkesson (lft), Breakpoint 2010: an ATmega88 at 17.73447 MHz, four times the colour subcarrier, two transistors and two diodes make a colour PAL picture and four-channel music. Run from his original images; the lab decodes it as a colour TV.'],
  ['a', 'www.linusakesson.net/scene/phasor'],
  ['s', ''],
  ['h', 'AVR NTSC'],
  ['p', 'Sagar G V, 2014: an ATmega16 at 14.31818 MHz, four times the NTSC colour subcarrier, a 74LS195 ring counter making four subcarrier phases and a few resistors and diodes draw a colour NTSC palette (MIT license). Run from his original image; the lab decodes it as a colour NTSC TV.'],
  ['a', 'github.com/s-gv/ntsc-avr'],
  ['s', ''],
  ['h', 'AVR TV GAME'],
  ['p', 'Ben Ryves, 2009: Tetris and Snake on an ATmega168 at 20 MHz, its tvText library drawing a PAL text screen through two resistors, played with a six-button joypad (MIT license). Run from his original image; the lab plays its joypad from the keyboard.'],
  ['a', 'benryves.com/avr-tv-game'],
  ['s', ''],
  ['h', 'TETRIS WITH MUSIC'],
  ['p', 'Chaveiro, 2026: the AVR TV Game with a Game Boy style four-voice sound engine (two pulse voices, a wave voice, noise) on a 5-bit R-2R DAC added to the board, rendered in the video interrupt\'s spare lines: Korobeiniki, Bach\'s Menuet from the French Suite No. 3 and an original tune, sound effects, PAL sync timing.'],
  ['s', ''],
  ['h', 'THIS PROJECT'],
  ['p', 'New compatible encoders for the V41 and the CV11, an optional shared-key mode for paired V41 boards, a text overlay, the schematics and board definitions, protocol notes, a Python emulator and tests. The lab: PAL signal model, 4051 mux routing, up to five firmware emulators per signal chain, frame scope, TV receiver model, CPU state, and the audio through each board\'s audio driver.'],
  ['a', 'github.com/chaveiro/Analog-Video-Lab'],
  ['s', ''],
  ['h', 'BUILT WITH'],
  ['p', 'avr8js (Wokwi) · React · Vite · TypeScript · hls.js · FFmpeg WASM'],
  ['s', ''],
  ['h', 'LICENSE'],
  ['p', 'GNU General Public License v3'],
  ['s', ''],
  ['h', 'A TECHNICAL AND HISTORICAL PRESERVATION'],
  ['p', 'Analog pay-TV is gone: every operator moved to digital. Receiving paid services without a subscription is illegal in most jurisdictions. Emulation only, not a hardware validation.'],
  ['s', ''],
  ['p', 'CVBS Emulator'],
  ['p', 'AVR Emulator'],
  ['p', 'Oscilloscope'],
  ['p', 'Audio Video Processor'],
  ['s', ''],
  ['h', 'Author'],
  ['p', 'Nuno Chaveiro'],
  ['p', '2026'],
  ['s', ''],
  ['p', 'Thanks for watching ▮'],
]

/** Auto-scroll speed, and how long it waits after the user scrolled, dragged or touched. */
const SCROLL_PX_PER_S = 30
const RESUME_AFTER_MS = 2500

/**
 * Credits roll: a scroll box moved by script, so the wheel, a mouse drag, touch and the scrollbar can scroll it
 * too. Auto-scroll keeps going under the pointer; it waits while dragged or touched and resumes shortly after; at the end it starts again (the roll
 * begins and ends with a box-high blank, so the jump is invisible). Off with reduced motion.
 */
function CreditsRoll() {
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const box = scrollRef.current
    if (!box) return
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches
    let position = box.scrollTop
    let holdUntil = 0
    let drag: { y: number; top: number } | null = null
    let last = performance.now()
    let frame = 0

    const tick = (now: number) => {
      const seconds = Math.min(0.1, (now - last) / 1000)
      last = now
      if (!reducedMotion && !drag && now >= holdUntil) {
        const max = box.scrollHeight - box.clientHeight
        position = position >= max ? 0 : position + SCROLL_PX_PER_S * seconds
        box.scrollTop = position
      }
      frame = requestAnimationFrame(tick)
    }
    const hold = () => { holdUntil = performance.now() + RESUME_AFTER_MS }
    // A scroll that is not ours (wheel, scrollbar, touch, keys): continue from there.
    const onScroll = () => { if (Math.abs(box.scrollTop - position) > 2) position = box.scrollTop }
    const onPointerDown = (event: PointerEvent) => {
      hold()
      if (event.pointerType !== 'mouse' || event.button !== 0) return
      // Links get their click; capturing the pointer for a drag would take it from them.
      if ((event.target as Element).closest('a')) return
      drag = { y: event.clientY, top: box.scrollTop }
      box.setPointerCapture(event.pointerId)
    }
    const onPointerMove = (event: PointerEvent) => {
      if (!drag) return
      box.scrollTop = drag.top - (event.clientY - drag.y)
      position = box.scrollTop
    }
    const onPointerUp = () => { drag = null; hold() }

    box.addEventListener('scroll', onScroll)
    box.addEventListener('wheel', hold, { passive: true })
    box.addEventListener('pointerdown', onPointerDown)
    box.addEventListener('pointermove', onPointerMove)
    box.addEventListener('pointerup', onPointerUp)
    box.addEventListener('pointercancel', onPointerUp)
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      box.removeEventListener('scroll', onScroll)
      box.removeEventListener('wheel', hold)
      box.removeEventListener('pointerdown', onPointerDown)
      box.removeEventListener('pointermove', onPointerMove)
      box.removeEventListener('pointerup', onPointerUp)
      box.removeEventListener('pointercancel', onPointerUp)
    }
  }, [])

  return <div className="credits-scroll" ref={scrollRef} tabIndex={0} aria-label="Credits text">
    <div className="credits-roll">
      {CREDITS.map(([kind, text], index) => kind === 'h'
        ? <h3 key={index}><TvIcon />{text}<TvIcon /></h3>
        : kind === 'a'
          ? <p key={index}><a href={`https://${text}`} target="_blank" rel="noopener noreferrer">{text}</a></p>
          : kind === 's' ? <br key={index} /> : <p key={index}>{text}</p>)}
    </div>
  </div>
}

/** Full-height credits panel over the page; × or Esc closes it. */
export function AboutPanel({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return <section className="page-panel credits-panel" role="dialog" aria-label="About">
    <header><PanelBar corner={<button className="panel-close" aria-label="Close about" title="Close (Esc)" onClick={onClose}>×</button>}>
      <PanelHeading icon={<InfoIcon className="panel-icon" />} title="About">Analog Video Lab</PanelHeading>
    </PanelBar></header>
    <div className="credits-body">
      <DancingLogo />
      <CreditsRoll />
    </div>
  </section>
}
