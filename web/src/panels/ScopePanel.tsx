import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { ScopeAudio } from '../lab/useLabAudio'
import type { OutputChain } from '../drivers/board/outputTimeline'
import { clamp, round } from '../core/math'
import type { CompositeVideoDriver, ForeignSource, LineZone, SourceSignal, VideoStandardDriver } from '../drivers/video/videoDriver'
import { COMPOSITE_STANDARDS, compositeDriverFor } from '../drivers/video/videoDrivers'
import type { PanelChrome } from './panelChrome'
import { ScopeIcon } from './icons'
import { PanelBar, PanelHeading } from './PanelHeading'

/** Point of the frame under the scope cursor. */
export type ScopeCursor = { line: number; u: number }

/** One trace: the source (`chain` = []) or a TV screen's signal (the output timelines from the source to it);
 *  `audio`: the panel has sound (a firmware audio driver on its path);
 *  `optional`: drawn only when switched on in the menu (AVGA's colour and sync channels). */
export type ScopeTrace = { id: string; label: string; color: string; chain: OutputChain; valid: boolean; audio?: boolean; optional?: boolean }

/** The latest audio of a trace's panel, or null (no audio graph, or the audio context is suspended). */
export type ReadAudio = (id: string) => ScopeAudio | null

/**
 * Audio on the scope: full scale (-1..1) spans -1.5 to -0.5 on the video volt scale, below the video (0 = sync tip,
 * 1 = peak white), and reads as 1 V peak to peak (±0.5 V). Shown alone (no video), it spans the whole 0..1 scale.
 */
const AUDIO_CENTER_V = { withVideo: -1, alone: 0.5 } as const
const AUDIO_HALF_SPAN_V = 0.5
/** Bottom of the scope's volt scale with video and audio together, and with one of them (the top is 1). */
const SCALE_BOTTOM_V = { both: AUDIO_CENTER_V.withVideo - AUDIO_HALF_SPAN_V, one: 0 } as const
/** Canvas height with one of video / audio, and with both. */
const SCOPE_HEIGHT = { one: 140, both: 560 } as const

/** Audio sample at a frame fraction (0..1), with the last frame of samples laid over the frame. */
function audioAt(audio: ScopeAudio, frameSeconds: number, frameFraction: number): number {
  const { samples, sampleRate } = audio
  const frameSamples = Math.min(samples.length - 1, frameSeconds * sampleRate)
  const position = samples.length - 1 - frameSamples + clamp(frameFraction, 0, 1) * frameSamples
  const index = Math.floor(position)
  const next = samples[Math.min(samples.length - 1, index + 1)]
  return samples[index] + (next - samples[index]) * (position - index)
}

/** Visible part of the frame in frame mode, as fractions of the full frame (0 = line 1 start, 1 = last line end). */
type FrameView = { start: number; end: number }

const FULL_FRAME: FrameView = { start: 0, end: 1 }
/** Narrowest view, µs (e.g. a few subcarrier cycles of the burst). */
const MIN_VIEW_US = 5
const minSpan = (driver: VideoStandardDriver) => MIN_VIEW_US / (driver.lineDurationUs * driver.lines)
/** Keyboard step of the range knobs. */
const KEY_STEP = 0.01

/** Frame line (1-based) and position within it (0..1) at a frame fraction. */
function lineAt(driver: VideoStandardDriver, frameFraction: number): ScopeCursor {
  // Rounded so exact line boundaries (e.g. 249 / 625 × 625) do not fall just short of the line.
  const continuousLine = Math.round(clamp(frameFraction, 0, 1) * driver.lines * 1e6) / 1e6
  const frameLine = Math.min(driver.lines, Math.max(1, Math.floor(continuousLine) + 1))
  return { line: frameLine, u: clamp(continuousLine - (frameLine - 1), 0, 1) }
}

/** Like `lineAt`, but a point on a line boundary is the end of the previous line (right edge of a view). */
function lineEndingAt(driver: VideoStandardDriver, frameFraction: number): ScopeCursor {
  const point = lineAt(driver, frameFraction)
  return point.u === 0 && point.line > 1 ? { line: point.line - 1, u: 1 } : frameFraction >= 1 ? { line: driver.lines, u: 1 } : point
}

/** Axis label of a frame point: line and position in that line. */
const pointLabel = (driver: VideoStandardDriver, { line, u }: ScopeCursor) => `Line ${line} · ${(u * driver.lineDurationUs).toFixed(2)} µs`

const ZONE_COLORS: Record<LineZone, string> = {
  'front-porch': 'rgba(255,255,255,0.50)',
  'sync-tip': 'rgba(255,190,0,0.50)',
  'breezeway': 'rgba(100,100,100,0.50)',
  'color-burst': 'rgba(220,55,55,0.50)',
  'back-porch': 'rgba(100,100,100,0.50)',
  'active-video': 'rgba(10,10,10,0.50)',
  'right-blanking': 'rgba(175,175,175,0.50)',
}

/**
 * Range bar under the frame scope: the left and right knobs set the start and end of the visible
 * part of the frame; dragging the window between them (or pressing the track) pans it.
 */
function FrameRangeBar({ driver, view, onChange }: { driver: VideoStandardDriver; view: FrameView; onChange: (view: FrameView) => void }) {
  const trackRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ part: 'start' | 'end' | 'window'; x: number; view: FrameView } | null>(null)
  const span = view.end - view.start
  const MIN_SPAN = minSpan(driver)

  const beginDrag = (part: 'start' | 'end' | 'window', from: FrameView) => (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { part, x: event.clientX, view: from }
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    const track = trackRef.current
    if (!drag || !track) return
    const dx = (event.clientX - drag.x) / track.clientWidth
    const { start, end } = drag.view
    if (drag.part === 'start') onChange({ start: clamp(start + dx, 0, end - MIN_SPAN), end })
    else if (drag.part === 'end') onChange({ start, end: clamp(end + dx, start + MIN_SPAN, 1) })
    else {
      const nextStart = clamp(start + dx, 0, 1 - (end - start))
      onChange({ start: nextStart, end: nextStart + (end - start) })
    }
  }

  const endDrag = () => { dragRef.current = null }

  /** Pressing the track outside the window centres the window there, then drags it. */
  const onTrackPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const track = trackRef.current
    if (!track || event.button !== 0) return
    const rect = track.getBoundingClientRect()
    const nextStart = clamp((event.clientX - rect.left) / rect.width - span / 2, 0, 1 - span)
    const next = { start: nextStart, end: nextStart + span }
    onChange(next)
    beginDrag('window', next)(event)
  }

  const onKnobKey = (part: 'start' | 'end') => (event: KeyboardEvent<HTMLSpanElement>) => {
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -KEY_STEP : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? KEY_STEP : 0
    if (!step) return
    event.preventDefault()
    if (part === 'start') onChange({ start: clamp(view.start + step, 0, view.end - MIN_SPAN), end: view.end })
    else onChange({ start: view.start, end: clamp(view.end + step, view.start + MIN_SPAN, 1) })
  }

  const knob = (part: 'start' | 'end') => {
    const value = part === 'start' ? view.start : view.end
    return <span className={`scope-range-knob ${part}`} role="slider" tabIndex={0} style={{ left: `${value * 100}%` }}
      aria-label={part === 'start' ? 'Frame view start' : 'Frame view end'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}
      aria-valuetext={`line ${Math.min(driver.lines, Math.floor(value * driver.lines) + (part === 'start' ? 1 : 0))}`}
      title={part === 'start' ? 'Drag to set the left edge of the view' : 'Drag to set the right edge of the view'}
      onPointerDown={beginDrag(part, view)} onKeyDown={onKnobKey(part)} />
  }

  return <div className="scope-range" ref={trackRef} onPointerDown={onTrackPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}>
    <div className="scope-range-window" style={{ left: `${view.start * 100}%`, width: `${span * 100}%` }} title="Drag to pan the view" onPointerDown={beginDrag('window', view)} />
    {knob('start')}
    {knob('end')}
  </div>
}

/** Composite standards whose guidelines the scope can show (left menu), in registry order. */
const GUIDE_STANDARDS: readonly CompositeVideoDriver[] = COMPOSITE_STANDARDS.flatMap((name) => compositeDriverFor(name) ?? [])

/**
 * Static scope layers for a canvas size and view: background (grid and, for each standard in `guides`, its line-zone
 * shading: sync, porches, burst, active video) and the line separators drawn over the traces. A standard's zones are
 * laid on the scope's time axis line by line from the frame start (its lines are the scope's own, or another
 * standard's at their own length, as a board of that standard sees the time). They only change with the size, the view
 * or the guides, not per snapshot, and each colour is filled or stroked as one path instead of one call per line zone.
 */
function drawStaticLayers(driver: CompositeVideoDriver, w: number, h: number, view: FrameView, guides: readonly CompositeVideoDriver[]): { background: HTMLCanvasElement; separators: HTMLCanvasElement } {
  const layer = () => Object.assign(document.createElement('canvas'), { width: w, height: h })
  const background = layer()
  const separators = layer()
  const contentWidth = w / (view.end - view.start)
  const panPx = view.start * contentWidth

  const bg = background.getContext('2d')
  if (bg) {
    bg.fillStyle = '#090d12'
    bg.fillRect(0, 0, w, h)
    bg.strokeStyle = '#26313a'
    bg.lineWidth = 1
    bg.beginPath()
    for (let x = 0; x <= w; x += w / 16) { bg.moveTo(x, 0); bg.lineTo(x, h) }
    for (let y = 0; y <= h; y += h / 8) { bg.moveTo(0, y); bg.lineTo(w, y) }
    bg.stroke()
    const frameUs = driver.lines * driver.lineDurationUs
    const pxPerUs = contentWidth / frameUs
    for (const guide of guides) {
      const lineUs = guide.lineDurationUs
      const first = Math.max(0, Math.floor((view.start * frameUs) / lineUs))
      const last = Math.ceil((view.end * frameUs) / lineUs)
      for (const span of guide.composite.lineZones) {
        bg.fillStyle = ZONE_COLORS[span.zone]
        bg.beginPath()
        for (let line = first; line < last; line++) {
          const x = (line + span.start) * lineUs * pxPerUs - panPx
          const width = (span.end - span.start) * lineUs * pxPerUs
          if (x + width < 0 || x > w) continue
          bg.rect(x, 0, width, h)
        }
        bg.fill()
      }
    }
  }

  const sep = separators.getContext('2d')
  if (sep) {
    sep.strokeStyle = '#26313a'
    sep.lineWidth = 0.45
    sep.beginPath()
    for (let frameLine = 1; frameLine <= driver.lines; frameLine++) {
      const screenX = frameLine / driver.lines * contentWidth - panPx
      if (screenX < 0 || screenX > w) continue
      sep.moveTo(screenX, 0)
      sep.lineTo(screenX, h)
    }
    sep.stroke()
  }
  return { background, separators }
}

function Scope({ driver, traces, pixels, signal, foreign, onCursor, onCursorLeave, onViewChange, redraw, viewVersion, readAudio, showVideo, guides, fillHeight }: {
  driver: CompositeVideoDriver
  /** Visible traces, drawn in order. */
  traces: readonly ScopeTrace[]
  /** Current source frame (RGBA, the source standard's raster). */
  pixels: Uint8ClampedArray | null
  /** How the source's composite is made (the encoder's: plain samples). */
  signal: SourceSignal
  /** The source made by another standard's encoder. */
  foreign?: ForeignSource
  onCursor: (u: number, line: number) => void
  onCursorLeave: () => void
  /** The visible part of the frame changed. */
  onViewChange: (view: FrameView) => void
  redraw: () => void
  viewVersion: number
  /** Draws the audio band and each trace's audio (null: no audio band). */
  readAudio: ReadAudio | null
  /** Draws the video traces. */
  showVideo: boolean
  /** Shades the standard's line zones (sync, porches, burst, active video) behind the traces. */
  /** Standards whose line zones are shaded behind the traces. */
  guides: readonly CompositeVideoDriver[]
  /** The canvas fills the panel's height (maximized): its resolution follows the displayed height. */
  fillHeight: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  /** The canvas is on screen: off screen (scrolled away) nothing is drawn, so the scope costs no CPU. */
  const [onScreen, setOnScreen] = useState(true)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const observer = new IntersectionObserver(([entry]) => setOnScreen(entry?.isIntersecting ?? true))
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])
  /** Displayed canvas height while `fillHeight` (0 until measured). */
  const [fillPx, setFillPx] = useState(0)
  const [view, setViewState] = useState<FrameView>(FULL_FRAME)
  /** Mirror of `view` for the native wheel listener and canvas drags. */
  const viewRef = useRef<FrameView>(FULL_FRAME)
  const dragRef = useRef<{ x: number; view: FrameView } | null>(null)
  /** Pointers down on the canvas (pointerId → clientX): one drags, two pinch. */
  const pointersRef = useRef(new Map<number, number>())
  /** Pinch start: finger distance, view, and the frame point between the fingers (kept under them). */
  const pinchRef = useRef<{ distance: number; view: FrameView; anchor: number } | null>(null)
  /** Last touch tap, for double-tap. */
  const lastTapRef = useRef<{ time: number; x: number } | null>(null)
  const [hover, setHover] = useState<{ u: number; line: number } | null>(null)
  /** Cached static layers and the size and view they were drawn for. */
  const layersRef = useRef<{ key: string; background: HTMLCanvasElement; separators: HTMLCanvasElement } | null>(null)
  const setView = useCallback((next: FrameView) => {
    viewRef.current = next
    setViewState(next)
    onViewChange(next)
  }, [onViewChange])

  /** Frame fraction under a horizontal canvas fraction. */
  const frameAt = (screenFraction: number) => viewRef.current.start + screenFraction * (viewRef.current.end - viewRef.current.start)
  /** Horizontal canvas fraction (0..1) of a client x. */
  const screenFraction = (canvas: HTMLCanvasElement, clientX: number) => {
    const rect = canvas.getBoundingClientRect()
    return clamp((clientX - rect.left) / rect.width, 0, 1)
  }
  /** Double-click / double-tap: show just the line under the pointer. */
  const zoomToLine = (canvas: HTMLCanvasElement, clientX: number) => {
    const { line: frameLine } = lineAt(driver, frameAt(screenFraction(canvas, clientX)))
    setView({ start: (frameLine - 1) / driver.lines, end: frameLine / driver.lines })
  }
  /** Readout cursor (and the cross on the original picture) at a client x. */
  const showCursor = (canvas: HTMLCanvasElement, clientX: number) => {
    const point = lineAt(driver, frameAt(screenFraction(canvas, clientX)))
    setHover(point)
    onCursor(point.u, point.line)
  }
  /** Pointer up / cancel: a remaining finger continues as a drag from where it is. */
  const releasePointer = (pointerId: number) => {
    const pointers = pointersRef.current
    pointers.delete(pointerId)
    if (pointers.size < 2) pinchRef.current = null
    const [remaining] = pointers.values()
    dragRef.current = remaining === undefined ? null : { x: remaining, view: viewRef.current }
  }

  useEffect(() => {
    let cancelled = false
    const canvas = ref.current
    if (!canvas || !onScreen) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const w = canvas.width
    const h = canvas.height

    // The visible window [start, end] of the frame stretched over the canvas width.
    const contentWidth = w / (view.end - view.start)
    const panPx = view.start * contentWidth
    const layersKey = `${driver.name}:${w}x${h}:${view.start}:${view.end}:${guides.map((guide) => guide.name).join(',')}`
    if (layersRef.current?.key !== layersKey) layersRef.current = { key: layersKey, ...drawStaticLayers(driver, w, h, view, guides) }
    const { background, separators } = layersRef.current

    const drawScope = (pixels: Uint8ClampedArray | null) => {
      if (cancelled) return
      ctx.drawImage(background, 0, 0)

      if (hover) {
        ctx.save()
        ctx.fillStyle = 'rgba(255,255,255,0.10)'
        const lineX = ((hover.line - 1 + hover.u) / driver.lines) * contentWidth - panPx
        ctx.fillRect(lineX - 2, 0, 4, h)
        ctx.restore()
      }

      // Video and audio together: audio in a band under the video; either alone uses the whole 0..1 scale.
      const both = readAudio !== null && showVideo
      const bottom = both ? SCALE_BOTTOM_V.both : SCALE_BOTTOM_V.one
      const audioCenter = both ? AUDIO_CENTER_V.withVideo : AUDIO_CENTER_V.alone
      /** Canvas y of a value on the volt scale (video: 0 = sync tip .. 1 = peak white). */
      const yOf = (volts: number) => ((1 - volts) / (1 - bottom)) * h

      const drawContinuous = ({ color, chain }: ScopeTrace) => {
        ctx.strokeStyle = color
        ctx.lineWidth = 1.8
        ctx.beginPath()
        for (let screenX = 0; screenX < w; screenX++) {
          const frameU = (screenX + panPx) / contentWidth
          const continuousLine = frameU * driver.lines
          const frameLine = Math.min(driver.lines, Math.max(1, Math.floor(continuousLine) + 1))
          const u = continuousLine - Math.floor(continuousLine)
          const level = driver.composite.signalAt(chain, frameLine, u, pixels, signal, foreign).normalized
          const y = yOf(level)
          if (screenX === 0) ctx.moveTo(screenX, y); else ctx.lineTo(screenX, y)
        }
        ctx.stroke()
      }

      // Audio: the last frame of samples over the same time axis, in the trace's colour.
      const frameSeconds = (driver.lines * driver.lineDurationUs) / 1e6
      const drawAudio = ({ id, color }: ScopeTrace) => {
        const audio = readAudio?.(id)
        if (!audio) return
        ctx.strokeStyle = color
        ctx.lineWidth = 1
        ctx.beginPath()
        for (let screenX = 0; screenX < w; screenX++) {
          const sample = clamp(audioAt(audio, frameSeconds, (screenX + panPx) / contentWidth), -1, 1)
          const y = yOf(audioCenter + sample * AUDIO_HALF_SPAN_V)
          if (screenX === 0) ctx.moveTo(screenX, y); else ctx.lineTo(screenX, y)
        }
        ctx.stroke()
      }

      ctx.save()
      ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip()
      if (readAudio) {
        // Audio zero line.
        ctx.strokeStyle = 'rgba(255,255,255,0.18)'
        ctx.lineWidth = 1
        ctx.beginPath(); ctx.moveTo(0, yOf(audioCenter)); ctx.lineTo(w, yOf(audioCenter)); ctx.stroke()
      }
      if (showVideo) for (const trace of traces) drawContinuous(trace)
      if (readAudio) for (const trace of traces) if (trace.audio) drawAudio(trace)
      ctx.restore()
      ctx.drawImage(separators, 0, 0)
    }

    drawScope(pixels)

    return () => { cancelled = true }
  }, [driver, traces, pixels, signal, foreign, viewVersion, redraw, hover, view, readAudio, showVideo, guides, onScreen])

  const wheelHandler = useCallback((event: WheelEvent) => {
    event.preventDefault()
    const rect = ref.current?.getBoundingClientRect()
    if (!rect) return
    // Zoom around the pointer: the frame point under it stays put.
    const mouseX = clamp((event.clientX - rect.left) / rect.width, 0, 1)
    const { start, end } = viewRef.current
    const pointer = start + mouseX * (end - start)
    const span = clamp((end - start) * (event.deltaY < 0 ? 0.8 : 1.25), minSpan(driver), 1)
    const nextStart = clamp(pointer - mouseX * span, 0, 1 - span)
    setView({ start: nextStart, end: nextStart + span })
  }, [setView, driver])

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    canvas.addEventListener('wheel', wheelHandler, { passive: false })
    return () => { canvas.removeEventListener('wheel', wheelHandler) }
  }, [wheelHandler])

  // Match the canvas resolution to its panel width, so the trace stays sharp on wide screens.
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const observer = new ResizeObserver(() => {
      const width = Math.max(320, Math.round(canvas.clientWidth))
      if (canvas.width !== width) {
        canvas.width = width
        redraw()
      }
      if (fillHeight) {
        setFillPx(Math.max(1, Math.round(canvas.clientHeight)))
        redraw()
      }
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [redraw, fillHeight])

  const firstLine = lineAt(driver, view.start).line
  const lastLine = lineAt(driver, view.end - 1e-9).line

  return <div className="scope-canvas-wrap">
    <canvas ref={ref} width={980} height={fillHeight && fillPx > 0 ? fillPx : readAudio && showVideo ? SCOPE_HEIGHT.both : SCOPE_HEIGHT.one} aria-label={`${driver.name} frame oscilloscope`}
      onPointerDown={(event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return
        const canvas = event.currentTarget
        canvas.setPointerCapture(event.pointerId)
        const pointers = pointersRef.current
        pointers.set(event.pointerId, event.clientX)
        if (pointers.size === 2) {
          // Second finger: pinch zoom around the point between the fingers.
          const [a, b] = pointers.values()
          pinchRef.current = { distance: Math.max(1, Math.abs(a - b)), view: viewRef.current, anchor: frameAt(screenFraction(canvas, (a + b) / 2)) }
          dragRef.current = null
          return
        }
        dragRef.current = { x: event.clientX, view: viewRef.current }
        if (event.pointerType !== 'touch') return
        showCursor(canvas, event.clientX)
        const last = lastTapRef.current
        if (last && event.timeStamp - last.time < 300 && Math.abs(event.clientX - last.x) < 24) {
          zoomToLine(canvas, event.clientX)
          lastTapRef.current = null
        } else {
          lastTapRef.current = { time: event.timeStamp, x: event.clientX }
        }
      }}
      onPointerMove={(event) => {
        const canvas = event.currentTarget
        const pointers = pointersRef.current
        if (pointers.has(event.pointerId)) pointers.set(event.pointerId, event.clientX)
        const pinch = pinchRef.current
        if (pinch && pointers.size >= 2) {
          const [a, b] = pointers.values()
          const span = clamp((pinch.view.end - pinch.view.start) * pinch.distance / Math.max(1, Math.abs(a - b)), minSpan(driver), 1)
          const nextStart = clamp(pinch.anchor - screenFraction(canvas, (a + b) / 2) * span, 0, 1 - span)
          setView({ start: nextStart, end: nextStart + span })
          return
        }
        // Mouse: hover readout; touch: only while a finger is down (no hover).
        if (event.pointerType === 'mouse' || pointers.has(event.pointerId)) showCursor(canvas, event.clientX)
        const drag = dragRef.current
        if (drag && pointers.has(event.pointerId)) {
          const span = drag.view.end - drag.view.start
          const nextStart = clamp(drag.view.start - ((event.clientX - drag.x) / canvas.getBoundingClientRect().width) * span, 0, 1 - span)
          setView({ start: nextStart, end: nextStart + span })
        }
      }}
      onDoubleClick={(event) => zoomToLine(event.currentTarget, event.clientX)}
      onPointerUp={(event) => releasePointer(event.pointerId)}
      onPointerCancel={(event) => releasePointer(event.pointerId)}
      onPointerLeave={(event) => {
        // The touch readout stays where the finger lifted; the mouse readout leaves with the pointer.
        if (event.pointerType !== 'mouse' || pointersRef.current.size > 0) return
        setHover(null)
        onCursorLeave()
      }}
    />
    <div className="scope-range-row">
      <FrameRangeBar driver={driver} view={view} onChange={setView} />
      <output aria-label="Visible lines">{firstLine === lastLine ? `Line ${firstLine}` : `Lines ${firstLine}–${lastLine}`} · {(1 / (view.end - view.start)).toFixed(1)}×</output>
      <button disabled={view.start === 0 && view.end === 1} onClick={() => setView(FULL_FRAME)} title="Show the full frame">Full frame</button>
    </div>
  </div>
}

/** Oscilloscope panel: full-frame traces of the source and of every TV screen of the loaded firmware. */
export function ScopePanel({ driver, traces, pixels, signal, foreign, onCursor, readAudio = null, onShowAudio, sectionProps, headerProps, onClose }: PanelChrome & {
  /** The scope plots the composite signal model. */
  driver: CompositeVideoDriver
  /** Every trace the scope can show (the source first); a TV screen trace is drawn while its program outputs valid video. */
  traces: readonly ScopeTrace[]
  /** Current source frame (RGBA, the source standard's raster). */
  pixels: Uint8ClampedArray | null
  /** How the source's composite is made: the signal model, or the standard's encoder (its plain samples, aliasing
   *  visible when zoomed out). */
  signal: SourceSignal
  /** The source made by another standard's encoder than the scope's (the Source TV's choice): plotted on the scope's
   *  time axis, as the boards get it. */
  foreign?: ForeignSource
  /** Hovered frame point (for the cross on the original picture); null when the pointer leaves. */
  onCursor: (cursor: ScopeCursor | null) => void
  /** Audio of the traces with `audio` (the lab's audio graph). */
  readAudio?: ReadAudio | null
  /** The scope shows (or stops showing) audio: the audio chains keep running only while it does or they are heard. */
  onShowAudio?: (shown: boolean) => void
}) {
  /** Traces switched off in the left menu. */
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  /** Optional traces switched on in the left menu. */
  const [enabled, setEnabled] = useState<ReadonlySet<string>>(new Set())
  const isOn = (trace: ScopeTrace) => (trace.optional ? enabled.has(trace.id) : !hidden.has(trace.id))
  /** Left menu "Show": the video traces, and the audio band under the video. */
  const [showVideo, setShowVideo] = useState(true)
  const [showAudio, setShowAudio] = useState(false)
  /** Left menu "Show PAL / NTSC guidelines": each standard's line zones shaded behind the traces. The scope's standard
   *  (the lab's, picked as for the scope itself) is on by default; a click overrides the choice until the scope's
   *  standard changes. */
  const [guideChoice, setGuideChoice] = useState(() => ({ standard: driver.name, on: { [driver.name]: true } as Record<string, boolean> }))
  if (guideChoice.standard !== driver.name) setGuideChoice({ standard: driver.name, on: { [driver.name]: true } })
  const guides = useMemo(() => GUIDE_STANDARDS.filter((standard) => guideChoice.on[standard.name]), [guideChoice])
  const setGuide = (name: string, on: boolean) => setGuideChoice((choice) => ({ ...choice, on: { ...choice.on, [name]: on } }))
  const [cursor, setCursor] = useState<ScopeCursor>({ u: 0.5, line: 250 })
  const [frameView, setFrameView] = useState<FrameView>(FULL_FRAME)
  const [viewVersion, setViewVersion] = useState(0)
  const redraw = useCallback(() => setViewVersion((version) => version + 1), [])
  /** The panel fills the browser window; Esc restores it. */
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    if (!maximized) return
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') setMaximized(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [maximized])

  const shown = useMemo(() => traces.filter((trace) => trace.valid && (trace.optional ? enabled.has(trace.id) : !hidden.has(trace.id))), [traces, hidden, enabled])
  const toggle = (trace: ScopeTrace, on: boolean) => (trace.optional ? setEnabled : setHidden)((current) => {
    const { id } = trace
    const next = new Set(current)
    if (on === Boolean(trace.optional)) next.add(id); else next.delete(id)
    return next
  })
  const hasAudio = readAudio !== null && traces.some((trace) => trace.audio)
  const audioReader = hasAudio && showAudio ? readAudio : null
  const audioShown = audioReader !== null
  useEffect(() => {
    onShowAudio?.(audioShown)
    return () => onShowAudio?.(false)
  }, [audioShown, onShowAudio])
  const voltages = showVideo ? shown.map(({ id, label, color, chain }) => {
    const sample = driver.composite.signalAt(chain, cursor.line, cursor.u, pixels, signal, foreign)
    return { id, label, color, value: sample.voltage.toFixed(2), level: sample.levelName ?? '' }
  }) : []
  const frameFraction = (cursor.line - 1 + cursor.u) / driver.lines
  const frameSeconds = (driver.lines * driver.lineDurationUs) / 1e6
  /** Audio readout (trace id → volts): live while the mouse is over the scope (or after a touch, whose readout stays
   *  where the finger lifted); after the mouse leaves it keeps the last values. */
  const [cursorActive, setCursorActive] = useState(false)
  const lastAudioRef = useRef<Record<string, string>>({})
  const liveAudio = cursorActive && audioReader ? Object.fromEntries(shown.flatMap(({ id, audio: withAudio }) => {
    const audio = withAudio ? audioReader(id) : null
    return audio ? [[id, (clamp(audioAt(audio, frameSeconds, frameFraction), -1, 1) * AUDIO_HALF_SPAN_V).toFixed(2)]] : []
  })) as Record<string, string> : null
  useEffect(() => { if (liveAudio) lastAudioRef.current = liveAudio })
  const audioReadout = liveAudio ?? lastAudioRef.current
  const audioLevels = audioReader ? shown.filter((trace) => trace.audio).map(({ id, label, color }) => ({ id, label, color, value: audioReadout[id] ?? '—' })) : []
  // Line type (e.g. Visible Image, Field Vertical Synch pulses) and the line zone under the cursor.
  const lineZoneLabel = driver.composite.lineZone(cursor.u).replaceAll('-', ' ')
  const lineTypeLabel = driver.composite.lineZoneName(cursor.line, cursor.u)
  const frameZoneLabel = lineTypeLabel === lineZoneLabel ? lineZoneLabel : `${lineTypeLabel} · ${lineZoneLabel}`

  return <section aria-label="Scope" {...sectionProps} className={`${sectionProps.className ?? ''}${maximized ? ' maximized' : ''}`}>
    <header {...headerProps}><PanelBar corner={<>
      <button className="panel-maximize" aria-pressed={maximized} aria-label={maximized ? 'Restore scope' : 'Maximize scope'} title={maximized ? 'Restore (Esc)' : 'Maximize to the browser window'} onClick={() => setMaximized((on) => !on)}>{maximized ? '❐' : '▢'}</button>
      <button className="panel-close" aria-label="Close scope" title="Close (reopen from ☰)" onClick={onClose}>×</button>
    </>}>
      <PanelHeading icon={<ScopeIcon className="panel-icon" />} title="Scope">{`Full ${driver.name} frame — continuous trace · ${driver.lines} lines × ${round(driver.lineDurationUs, 3)} µs ≈ ${round(1000 / driver.frameRate, 1)} ms`}</PanelHeading>
    </PanelBar></header>
    <div className="panel-body">
      <nav className="panel-menu" aria-label="Scope traces">
        <div className="tab-group">
          <span>Traces</span>
          {traces.map((trace) => <label className="check" key={trace.id} title={trace.valid ? undefined : 'No valid video yet'}>
            <input type="checkbox" checked={isOn(trace)} onChange={(event) => toggle(trace, event.target.checked)} />
            <i style={{ background: trace.color }} />{trace.label}
          </label>)}
        </div>
        <div className="tab-group">
          <span>Options</span>
          <label className="check" title="Video of each trace">
            <input type="checkbox" checked={showVideo} onChange={(event) => setShowVideo(event.target.checked)} />Show video
          </label>
          {hasAudio && <label className="check" title="Audio of each trace under the video (1 V peak to peak, -1.5 to -0.5 V on the scale)">
            <input type="checkbox" checked={showAudio} onChange={(event) => setShowAudio(event.target.checked)} />Show audio
          </label>}
          {GUIDE_STANDARDS.map((standard) => <label className="check" key={standard.name}
            title={`The ${standard.name} line zones shaded behind the traces: front porch, sync, breezeway, colour burst, back porch, active video${standard === driver
              ? ` (the scope's standard: on by default)`
              : ` (its ${round(standard.lineDurationUs, 3)} µs lines laid from the frame start on the scope's ${driver.name} time axis)`}`}>
            <input type="checkbox" checked={guideChoice.on[standard.name] ?? false} onChange={(event) => setGuide(standard.name, event.target.checked)} />Show {standard.name} guidelines
          </label>)}
        </div>
      </nav>
      <div className="panel-content">
        <Scope driver={driver} traces={shown} pixels={pixels} signal={signal} foreign={foreign}
          onCursor={(u, hoverLine) => { setCursor({ u, line: hoverLine }); setCursorActive(true); onCursor({ u, line: hoverLine }) }}
          onCursorLeave={() => { setCursorActive(false); onCursor(null) }} onViewChange={setFrameView} redraw={redraw} viewVersion={viewVersion} readAudio={audioReader} showVideo={showVideo} guides={guides} fillHeight={maximized} />
        <div className="scope-axis">
          <span className="scope-axis-edge">{pointLabel(driver, lineAt(driver, frameView.start))}</span>
          <div className="scope-axis-readout">
            <span className="scope-cell scope-cell-time">{(frameFraction * frameSeconds * 1000).toFixed(3)} ms</span>
            <span className="scope-cell scope-cell-line">Line {cursor.line}</span>
            <span className="scope-cell scope-cell-position">{(cursor.u * driver.lineDurationUs).toFixed(2)} µs</span>
            <span className="scope-cell scope-cell-zone" title={frameZoneLabel}>{frameZoneLabel}</span>
            {voltages.length === 0 && showVideo && <span className="scope-cell">— V</span>}
            {voltages.map((each) => <span className="scope-cell scope-cell-value" key={each.id}>
              <i style={{ background: each.color }} />{each.label} <b>{each.value} V</b> <em>{each.level && `(${each.level})`}</em>
            </span>)}
            {audioLevels.map((each) => <span className="scope-cell scope-cell-value scope-cell-audio" key={`audio-${each.id}`}>
              <i style={{ background: each.color }} />{each.label} audio <b>{each.value} V</b>
            </span>)}
          </div>
          <span className="scope-axis-edge">{pointLabel(driver, lineEndingAt(driver, frameView.end))}</span>
        </div>
      </div>
    </div>
  </section>
}
