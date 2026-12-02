import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { clamp, type LineZone, type SignalChain, type VideoStandardDriver } from '../video-driver/videoDriver'
import type { PanelChrome } from './panelChrome'

/** Point of the frame under the scope cursor. */
export type ScopeCursor = { line: number; u: number }

/** One trace: the source (`chain` = []) or a TV screen's signal (the mux timelines from the source to it). */
export type ScopeTrace = { id: string; label: string; color: string; chain: SignalChain; valid: boolean }

/** Visible part of the frame in frame mode, as fractions of the full frame (0 = line 1 start, 1 = last line end). */
type FrameView = { start: number; end: number }

const FULL_FRAME: FrameView = { start: 0, end: 1 }
/** Narrowest view: one line. */
const minSpan = (driver: VideoStandardDriver) => 1 / driver.lines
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

/**
 * Static scope layers for a canvas size and view: background (grid and line-zone shading) and the line
 * separators drawn over the traces. They only change with the size or the view, not per snapshot, and
 * each colour is filled or stroked as one path instead of one call per line zone.
 */
function drawStaticLayers(driver: VideoStandardDriver, w: number, h: number, view: FrameView): { background: HTMLCanvasElement; separators: HTMLCanvasElement } {
  const layer = () => Object.assign(document.createElement('canvas'), { width: w, height: h })
  const background = layer()
  const separators = layer()
  const contentWidth = w / (view.end - view.start)
  const panPx = view.start * contentWidth
  const lineWidth = contentWidth / driver.lines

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
    for (const span of driver.lineZones) {
      bg.fillStyle = ZONE_COLORS[span.zone]
      bg.beginPath()
      for (let frameLine = 1; frameLine <= driver.lines; frameLine++) {
        const lineX = ((frameLine - 1) / driver.lines) * contentWidth - panPx
        if (lineX + lineWidth < 0 || lineX > w) continue
        bg.rect(lineX + span.start * lineWidth, 0, (span.end - span.start) * lineWidth, h)
      }
      bg.fill()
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

function Scope({ driver, traces, pixels, onCursor, onCursorLeave, onViewChange, redraw, viewVersion }: {
  driver: VideoStandardDriver
  /** Visible traces, drawn in order. */
  traces: readonly ScopeTrace[]
  /** Current source frame (RGBA, driver raster). */
  pixels: Uint8ClampedArray | null
  onCursor: (u: number, line: number) => void
  onCursorLeave: () => void
  /** The visible part of the frame changed. */
  onViewChange: (view: FrameView) => void
  redraw: () => void
  viewVersion: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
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
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const w = canvas.width
    const h = canvas.height

    // The visible window [start, end] of the frame stretched over the canvas width.
    const contentWidth = w / (view.end - view.start)
    const panPx = view.start * contentWidth
    const layersKey = `${driver.name}:${w}x${h}:${view.start}:${view.end}`
    if (layersRef.current?.key !== layersKey) layersRef.current = { key: layersKey, ...drawStaticLayers(driver, w, h, view) }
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

      const drawContinuous = ({ color, chain }: ScopeTrace) => {
        ctx.strokeStyle = color
        ctx.lineWidth = 1.8
        ctx.beginPath()
        for (let screenX = 0; screenX < w; screenX++) {
          const frameU = (screenX + panPx) / contentWidth
          const continuousLine = frameU * driver.lines
          const frameLine = Math.min(driver.lines, Math.max(1, Math.floor(continuousLine) + 1))
          const u = continuousLine - Math.floor(continuousLine)
          const level = driver.signalAt(chain, frameLine, u, pixels).normalized
          const y = h - level * h
          if (screenX === 0) ctx.moveTo(screenX, y); else ctx.lineTo(screenX, y)
        }
        ctx.stroke()
      }

      ctx.save()
      ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip()
      for (const trace of traces) drawContinuous(trace)
      ctx.restore()
      ctx.drawImage(separators, 0, 0)
    }

    drawScope(pixels)

    return () => { cancelled = true }
  }, [driver, traces, pixels, viewVersion, redraw, hover, view])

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
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [redraw])

  const firstLine = lineAt(driver, view.start).line
  const lastLine = lineAt(driver, view.end - 1e-9).line

  return <div className="scope-canvas-wrap">
    <canvas ref={ref} width={980} height={280} aria-label={`${driver.name} frame oscilloscope`}
      title="Wheel or pinch: zoom · drag: pan · double-click / double-tap: zoom to that line"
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
export function ScopePanel({ driver, traces, pixels, onCursor, sectionProps, headerProps, onClose }: PanelChrome & {
  driver: VideoStandardDriver
  /** Every trace the scope can show (the source first); a TV screen trace is drawn while its program outputs valid video. */
  traces: readonly ScopeTrace[]
  /** Current source frame (RGBA, driver raster). */
  pixels: Uint8ClampedArray | null
  /** Hovered frame point (for the cross on the original picture); null when the pointer leaves. */
  onCursor: (cursor: ScopeCursor | null) => void
}) {
  /** Traces switched off in the left menu. */
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const [cursor, setCursor] = useState<ScopeCursor>({ u: 0.5, line: 250 })
  const [frameView, setFrameView] = useState<FrameView>(FULL_FRAME)
  const [viewVersion, setViewVersion] = useState(0)
  const redraw = useCallback(() => setViewVersion((version) => version + 1), [])

  const shown = useMemo(() => traces.filter((trace) => trace.valid && !hidden.has(trace.id)), [traces, hidden])
  const toggle = (id: string, on: boolean) => setHidden((current) => {
    const next = new Set(current)
    if (on) next.delete(id); else next.add(id)
    return next
  })
  const cursorVoltage = shown
    .map(({ label, chain }) => {
      const signal = driver.signalAt(chain, cursor.line, cursor.u, pixels)
      return `${label} ${signal.voltage.toFixed(2)} V${signal.levelName ? ` (${signal.levelName})` : ''}`
    })
    .join(' · ') || '— V'
  // Line type (e.g. Visible Image, Field Vertical Synch pulses) and the line zone under the cursor.
  const lineZoneLabel = driver.lineZone(cursor.u).replaceAll('-', ' ')
  const lineTypeLabel = driver.lineZoneName(cursor.line, cursor.u)
  const frameZoneLabel = lineTypeLabel === lineZoneLabel ? lineZoneLabel : `${lineTypeLabel} · ${lineZoneLabel}`

  return <section aria-label="Scope" {...sectionProps}>
    <header {...headerProps}>
      <div><h2>Scope</h2><p>{`Full ${driver.name} frame — continuous trace · ${driver.lines} lines × ${driver.lineDurationUs} µs ≈ ${1000 / driver.frameRate} ms`}</p></div>
      <button className="panel-close" aria-label="Close scope" title="Close (reopen from ☰)" onClick={onClose}>×</button>
    </header>
    <div className="panel-body">
      <nav className="panel-menu" aria-label="Scope traces">
        <div className="tab-group">
          <span>Traces</span>
          {traces.map((trace) => <label className="check" key={trace.id} title={trace.valid ? undefined : 'No valid video yet'}>
            <input type="checkbox" checked={!hidden.has(trace.id)} onChange={(event) => toggle(trace.id, event.target.checked)} />
            <i style={{ background: trace.color }} />{trace.label}
          </label>)}
        </div>
      </nav>
      <div className="panel-content">
        <Scope driver={driver} traces={shown} pixels={pixels}
          onCursor={(u, hoverLine) => { setCursor({ u, line: hoverLine }); onCursor({ u, line: hoverLine }) }}
          onCursorLeave={() => onCursor(null)} onViewChange={setFrameView} redraw={redraw} viewVersion={viewVersion} />
        <div className="scope-axis"><span>{pointLabel(driver, lineAt(driver, frameView.start))}</span><strong>{`${(((cursor.line - 1 + cursor.u) * driver.lineDurationUs) / 1000).toFixed(3)} ms · Line ${cursor.line} · ${(cursor.u * driver.lineDurationUs).toFixed(2)} µs · ${frameZoneLabel} · ${cursorVoltage}`}</strong><span>{pointLabel(driver, lineEndingAt(driver, frameView.end))}</span></div>
      </div>
    </div>
  </section>
}
