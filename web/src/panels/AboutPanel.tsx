import { useEffect, useRef, useState } from 'react'

/**
 * About: the logo's PAL line dancing (sync tip, burst and video levels move), and the credits from the
 * READMEs scrolling upwards in green. Opened from the ☰ menu or the top-left logo as a full-height panel over the page.
 */

/** The favicon's PAL line (sync, burst, video steps) in three poses with the same path commands, so SVG can morph them. */
const LINE_POSES = [
  'M7 27h5v8h5v-8h3l1.5-3 1.5 6 1.5-6 1.5 3h1v-12h5v8h4v-4h4',
  'M7 27h5v6h5v-6h3l1.5-5 1.5 10 1.5-10 1.5 5h1v-9h5v4h4v-7h4',
  'M7 27h5v9h5v-9h3l1.5-2 1.5 4 1.5-4 1.5 2h1v-14h5v10h4v-2h4',
]

/** Dance period (morph of the line) and bob period, normal and while hovered, in seconds. */
const DANCE_S = { normal: [1.6, 0.8], fast: [0.4, 0.2] } as const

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
  const [rest, up, down] = LINE_POSES
  const [morph, bob] = hovered ? DANCE_S.fast : DANCE_S.normal
  return <svg className={className} viewBox="0 0 48 48" role="img" aria-label={label}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
    <rect x="2" y="2" width="44" height="44" rx="9" fill="#0d1319" stroke="#50e3c2" strokeWidth="2.5" />
    {/* Keyed by speed: the animations restart with the new period. */}
    <path key={still && !hovered ? 'still' : morph} d={rest} fill="none" stroke="#50e3c2" strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round">
      {(!still || hovered) && <>
        <animate attributeName="d" dur={`${morph}s`} repeatCount="indefinite" values={[rest, up, rest, down, rest].join(';')} />
        <animateTransform attributeName="transform" type="translate" dur={`${bob}s`} repeatCount="indefinite" values="0 0;0 -1.2;0 0;0 0.8;0 0" />
      </>}
    </path>
  </svg>
}

/** Scrolling credits: [kind, text]; `h` = heading, `p` = line, `a` = link (https://text, new tab), `s` = spacer. */
const CREDITS: readonly (readonly ['h' | 'p' | 'a' | 's', string])[] = [
  ['h', 'ANALOG VIDEO LAB + ENCODER/DECODER'],
  ['p', 'A browser laboratory for analog PAL video (CVBS)'],
  ['p', 'running the real V41 encoder and decoder firmware'],
  ['p', 'on two emulated AT90S1200 cores, in real time'],
  ['s', ''],
  ['h', 'THE V41 BOX'],
  ['p', 'Atmel AT90S1200 · 4051 analog multiplexer'],
  ['p', '4066 analog switches · 10 MHz crystal pulled to line sync'],
  ['p', 'Known in Portugal as Processador de Vídeo Multifunções,'],
  ['p', 'Dejav and "Box TVRabo", from about 1997 to 2007'],
  ['p', 'It watched the line sync and re-inverted the video'],
  ['p', 'and colour burst that the operator had inverted;'],
  ['p', 'data lines 5 and 317 told it which parts to flip'],
  ['s', ''],
  ['h', 'ORIGINAL DECODER FIRMWARE'],
  ['p', 'Author is Luis, known as "Gremlins" in the forums (2002–2006)'],
  ['p', 'preserved with his original Portuguese comments'],
  ['s', ''],
  ['h', 'THIS PROJECT'],
  ['p', 'A new compatible encoder for the same hardware'],
  ['p', 'Optional shared-key mode for paired boards'],
  ['p', 'Schematic, protocol notes, Python emulator and tests'],
  ['p', 'The lab: PAL signal model, 4051 mux routing, frame scope,'],
  ['p', 'TV receiver model, firmware emulator with CPU state'],
  ['a', 'github.com/chaveiro/Analog-Video-Lab'],
  ['s', ''],
  ['h', 'BUILT WITH'],
  ['p', 'avr8js (Wokwi) · React · Vite · TypeScript'],
  ['p', 'hls.js · FFmpeg WASM'],
  ['s', ''],
  ['h', 'LICENSE'],
  ['p', 'GNU General Public License v3'],
  ['s', ''],
  ['h', 'A TECHNICAL AND HISTORICAL PRESERVATION'],
  ['p', 'Analog pay-TV is gone: every operator moved to digital.'],
  ['p', 'Receiving paid services without a subscription'],
  ['p', 'is illegal in most jurisdictions.'],
  ['p', 'Emulation only, not a hardware validation.'],
  ['s', ''],
  ['p', 'Thanks for watching ▮'],
]

/** Auto-scroll speed, and how long it waits after the user scrolled, dragged or touched. */
const SCROLL_PX_PER_S = 30
const RESUME_AFTER_MS = 2500

/**
 * Credits roll: a scroll box moved by script, so the wheel, a mouse drag, touch and the scrollbar can scroll it
 * too. Auto-scroll pauses while hovered or held and resumes shortly after; at the end it starts again (the roll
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
    let hovering = false
    let drag: { y: number; top: number } | null = null
    let last = performance.now()
    let frame = 0

    const tick = (now: number) => {
      const seconds = Math.min(0.1, (now - last) / 1000)
      last = now
      if (!reducedMotion && !hovering && !drag && now >= holdUntil) {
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
    const onEnter = (event: PointerEvent) => { if (event.pointerType === 'mouse') hovering = true }
    const onLeave = () => { hovering = false }

    box.addEventListener('scroll', onScroll)
    box.addEventListener('wheel', hold, { passive: true })
    box.addEventListener('pointerdown', onPointerDown)
    box.addEventListener('pointermove', onPointerMove)
    box.addEventListener('pointerup', onPointerUp)
    box.addEventListener('pointercancel', onPointerUp)
    box.addEventListener('pointerenter', onEnter)
    box.addEventListener('pointerleave', onLeave)
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      box.removeEventListener('scroll', onScroll)
      box.removeEventListener('wheel', hold)
      box.removeEventListener('pointerdown', onPointerDown)
      box.removeEventListener('pointermove', onPointerMove)
      box.removeEventListener('pointerup', onPointerUp)
      box.removeEventListener('pointercancel', onPointerUp)
      box.removeEventListener('pointerenter', onEnter)
      box.removeEventListener('pointerleave', onLeave)
    }
  }, [])

  return <div className="credits-scroll" ref={scrollRef} tabIndex={0} aria-label="Credits text" title="Scroll with the wheel or drag; hover pauses">
    <div className="credits-roll">
      {CREDITS.map(([kind, text], index) => kind === 'h'
        ? <h3 key={index}>{text}</h3>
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
    <header>
      <div><h2>About</h2><p>Analog Video Lab + Encoder/Decoder</p></div>
      <button className="panel-close" aria-label="Close about" title="Close (Esc)" onClick={onClose}>×</button>
    </header>
    <div className="credits-body">
      <DancingLogo />
      <CreditsRoll />
    </div>
  </section>
}
