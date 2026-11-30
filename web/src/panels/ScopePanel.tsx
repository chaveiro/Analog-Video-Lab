import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { AvrRun } from '../avrRuntime'
import { clamp, type LineZone, type PortStreams, type SignalLayer } from '../videoDriver'
import { videoDriver } from '../videoStandard'
import type { PanelChrome } from './panelChrome'

/** Point of the frame under the scope cursor. */
export type ScopeCursor = { line: number; u: number }

/** Visible part of the frame in frame mode, as fractions of the full frame (0 = line 1 start, 1 = last line end). */
type FrameView = { start: number; end: number }

const FULL_FRAME: FrameView = { start: 0, end: 1 }
/** Narrowest view: one line. */
const MIN_SPAN = 1 / videoDriver.lines
/** Keyboard step of the range knobs. */
const KEY_STEP = 0.01

/** Frame line (1-based) and position within it (0..1) at a frame fraction. */
function lineAt(frameFraction: number): ScopeCursor {
  // Rounded so exact line boundaries (e.g. 249 / 625 × 625) do not fall just short of the line.
  const continuousLine = Math.round(clamp(frameFraction, 0, 1) * videoDriver.lines * 1e6) / 1e6
  const frameLine = Math.min(videoDriver.lines, Math.max(1, Math.floor(continuousLine) + 1))
  return { line: frameLine, u: clamp(continuousLine - (frameLine - 1), 0, 1) }
}

/** Like `lineAt`, but a point on a line boundary is the end of the previous line (right edge of a view). */
function lineEndingAt(frameFraction: number): ScopeCursor {
  const point = lineAt(frameFraction)
  return point.u === 0 && point.line > 1 ? { line: point.line - 1, u: 1 } : frameFraction >= 1 ? { line: videoDriver.lines, u: 1 } : point
}

/** Axis label of a frame point: line and position in that line. */
const pointLabel = ({ line, u }: ScopeCursor) => `Line ${line} · ${(u * videoDriver.lineDurationUs).toFixed(2)} µs`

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
function FrameRangeBar({ view, onChange }: { view: FrameView; onChange: (view: FrameView) => void }) {
  const trackRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ part: 'start' | 'end' | 'window'; x: number; view: FrameView } | null>(null)
  const span = view.end - view.start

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
      aria-valuetext={`line ${Math.min(videoDriver.lines, Math.floor(value * videoDriver.lines) + (part === 'start' ? 1 : 0))}`}
      title={part === 'start' ? 'Drag to set the left edge of the view' : 'Drag to set the right edge of the view'}
      onPointerDown={beginDrag(part, view)} onKeyDown={onKnobKey(part)} />
  }

  return <div className="scope-range" ref={trackRef} onPointerDown={onTrackPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}>
    <div className="scope-range-window" style={{ left: `${view.start * 100}%`, width: `${span * 100}%` }} title="Drag to pan the view" onPointerDown={beginDrag('window', view)} />
    {knob('start')}
    {knob('end')}
  </div>
}

function Scope({ original, encoded, decoded, pixels, avrRun, onCursor, onCursorLeave, onViewChange, redraw, viewVersion }: {
  original: boolean
  encoded: boolean
  decoded: boolean
  /** Current source frame (RGBA, driver raster). */
  pixels: Uint8ClampedArray | null
  avrRun: AvrRun | null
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
  const [hover, setHover] = useState<{ u: number; line: number } | null>(null)
  const setView = useCallback((next: FrameView) => {
    viewRef.current = next
    setViewState(next)
    onViewChange(next)
  }, [onViewChange])

  /** Frame fraction under a horizontal canvas fraction. */
  const frameAt = (screenFraction: number) => viewRef.current.start + screenFraction * (viewRef.current.end - viewRef.current.start)

  useEffect(() => {
    let cancelled = false
    const canvas = ref.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const w = canvas.width
    const h = canvas.height

    const ports: PortStreams = { encoder: avrRun?.enc, decoder: avrRun?.dec }
    // The visible window [start, end] of the frame stretched over the canvas width.
    const contentWidth = w / (view.end - view.start)
    const panPx = view.start * contentWidth

    const drawScope = (pixels: Uint8ClampedArray | null) => {
      if (cancelled) return
      ctx.fillStyle = '#090d12'
      ctx.fillRect(0, 0, w, h)
      ctx.strokeStyle = '#26313a'
      ctx.lineWidth = 1
      for (let x = 0; x <= w; x += w / 16) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke() }
      for (let y = 0; y <= h; y += h / 8) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke() }

      const lineWidth = contentWidth / videoDriver.lines
      for (let frameLine = 1; frameLine <= videoDriver.lines; frameLine++) {
        const lineX = ((frameLine - 1) / videoDriver.lines) * contentWidth - panPx
        if (lineX + lineWidth < 0 || lineX > w) continue
        for (const span of videoDriver.lineZones) {
          ctx.fillStyle = ZONE_COLORS[span.zone]
          ctx.fillRect(lineX + span.start * lineWidth, 0, (span.end - span.start) * lineWidth, h)
        }
      }

      if (hover) {
        ctx.save()
        ctx.fillStyle = 'rgba(255,255,255,0.10)'
        const lineX = ((hover.line - 1 + hover.u) / videoDriver.lines) * contentWidth - panPx
        ctx.fillRect(lineX - 2, 0, 4, h)
        ctx.restore()
      }

      const drawContinuous = (color: string, layer: SignalLayer) => {
        ctx.strokeStyle = color
        ctx.lineWidth = 1.8
        ctx.beginPath()
        for (let screenX = 0; screenX < w; screenX++) {
          const frameU = (screenX + panPx) / contentWidth
          const continuousLine = frameU * videoDriver.lines
          const frameLine = Math.min(videoDriver.lines, Math.max(1, Math.floor(continuousLine) + 1))
          const u = continuousLine - Math.floor(continuousLine)
          const level = videoDriver.layerSignalAt(layer, frameLine, u, pixels, ports).normalized
          const y = h - level * h
          if (screenX === 0) ctx.moveTo(screenX, y); else ctx.lineTo(screenX, y)
        }
        ctx.stroke()
      }

      ctx.save()
      ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip()
      if (original) drawContinuous('#dce7e4', 'original')
      if (encoded && avrRun?.validEncoder) drawContinuous('#50e3c2', 'encoded')
      if (decoded && avrRun?.validDecoder) drawContinuous('#ff8c42', 'decoded')
      for (let frameLine = 1; frameLine <= videoDriver.lines; frameLine++) {
        const screenX = frameLine / videoDriver.lines * contentWidth - panPx
        if (screenX < 0 || screenX > w) continue
        ctx.strokeStyle = '#26313a'; ctx.lineWidth = 0.45
        ctx.beginPath(); ctx.moveTo(screenX, 0); ctx.lineTo(screenX, h); ctx.stroke()
      }
      ctx.restore()
    }

    drawScope(pixels)

    return () => { cancelled = true }
  }, [original, encoded, decoded, pixels, avrRun, viewVersion, redraw, hover, view])

  const wheelHandler = useCallback((event: WheelEvent) => {
    event.preventDefault()
    const rect = ref.current?.getBoundingClientRect()
    if (!rect) return
    // Zoom around the pointer: the frame point under it stays put.
    const mouseX = clamp((event.clientX - rect.left) / rect.width, 0, 1)
    const { start, end } = viewRef.current
    const pointer = start + mouseX * (end - start)
    const span = clamp((end - start) * (event.deltaY < 0 ? 0.8 : 1.25), MIN_SPAN, 1)
    const nextStart = clamp(pointer - mouseX * span, 0, 1 - span)
    setView({ start: nextStart, end: nextStart + span })
  }, [setView])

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

  const firstLine = lineAt(view.start).line
  const lastLine = lineAt(view.end - 1e-9).line

  return <div className="scope-canvas-wrap">
    <canvas ref={ref} width={980} height={280} aria-label={`${videoDriver.name} frame oscilloscope`}
      title="Wheel: zoom · drag: pan · double-click: zoom to that line"
      onMouseDown={(event) => {
        if (event.button !== 0) return
        dragRef.current = { x: event.clientX, view: viewRef.current }
      }}
      onMouseMove={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        const point = lineAt(frameAt(clamp((event.clientX - rect.left) / rect.width, 0, 1)))
        setHover(point)
        onCursor(point.u, point.line)
        const drag = dragRef.current
        if (drag) {
          const span = drag.view.end - drag.view.start
          const nextStart = clamp(drag.view.start - ((event.clientX - drag.x) / rect.width) * span, 0, 1 - span)
          setView({ start: nextStart, end: nextStart + span })
        }
      }}
      onDoubleClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        const { line: frameLine } = lineAt(frameAt(clamp((event.clientX - rect.left) / rect.width, 0, 1)))
        setView({ start: (frameLine - 1) / videoDriver.lines, end: frameLine / videoDriver.lines })
      }}
      onMouseUp={() => { dragRef.current = null }}
      onMouseLeave={() => { dragRef.current = null; setHover(null); onCursorLeave() }}
    />
    <div className="scope-range-row">
      <FrameRangeBar view={view} onChange={setView} />
      <output aria-label="Visible lines">{firstLine === lastLine ? `Line ${firstLine}` : `Lines ${firstLine}–${lastLine}`} · {(1 / (view.end - view.start)).toFixed(1)}×</output>
      <button disabled={view.start === 0 && view.end === 1} onClick={() => setView(FULL_FRAME)} title="Show the full frame">Full frame</button>
    </div>
  </div>
}

/** Oscilloscope panel: full-frame traces of the original, encoded and decoded signals. */
export function ScopePanel({ pixels, avrRun, onCursor, sectionProps, headerProps, onClose }: PanelChrome & {
  /** Current source frame (RGBA, driver raster). */
  pixels: Uint8ClampedArray | null
  avrRun: AvrRun | null
  /** Hovered frame point (for the cross on the original picture); null when the pointer leaves. */
  onCursor: (cursor: ScopeCursor | null) => void
}) {
  const [original, setOriginal] = useState(true)
  const [encoded, setEncoded] = useState(true)
  const [decoded, setDecoded] = useState(true)
  const [cursor, setCursor] = useState<ScopeCursor>({ u: 0.5, line: 250 })
  const [frameView, setFrameView] = useState<FrameView>(FULL_FRAME)
  const [viewVersion, setViewVersion] = useState(0)
  const redraw = useCallback(() => setViewVersion((version) => version + 1), [])

  const ports: PortStreams = { encoder: avrRun?.enc, decoder: avrRun?.dec }
  const layers: { label: string; layer: SignalLayer }[] = []
  if (original) layers.push({ label: 'Original', layer: 'original' })
  if (encoded && avrRun?.validEncoder) layers.push({ label: 'Encoded', layer: 'encoded' })
  if (decoded && avrRun?.validDecoder) layers.push({ label: 'Decoded', layer: 'decoded' })
  const cursorVoltage = layers
    .map(({ label, layer }) => {
      const signal = videoDriver.layerSignalAt(layer, cursor.line, cursor.u, pixels, ports)
      return `${label} ${signal.voltage.toFixed(2)} V${signal.levelName ? ` (${signal.levelName})` : ''}`
    })
    .join(' · ') || '— V'
  // Line type (e.g. Visible Image, Field Vertical Synch pulses) and the line zone under the cursor.
  const lineZoneLabel = videoDriver.lineZone(cursor.u).replaceAll('-', ' ')
  const lineTypeLabel = videoDriver.lineZoneName(cursor.line, cursor.u)
  const frameZoneLabel = lineTypeLabel === lineZoneLabel ? lineZoneLabel : `${lineTypeLabel} · ${lineZoneLabel}`

  return <section aria-label="Scope" {...sectionProps}>
    <header {...headerProps}>
      <div><h2>Scope</h2><p>{`Full ${videoDriver.name} frame — continuous trace · ${videoDriver.lines} lines × ${videoDriver.lineDurationUs} µs ≈ ${1000 / videoDriver.frameRate} ms`}</p></div>
      <button className="panel-close" aria-label="Close scope" title="Close (reopen from ☰)" onClick={onClose}>×</button>
    </header>
    <div className="panel-body">
      <nav className="panel-menu" aria-label="Scope traces">
        <div className="tab-group">
          <span>Traces</span>
          <label className="check"><input type="checkbox" checked={original} onChange={(e) => setOriginal(e.target.checked)} /><i className="white" />Original</label>
          <label className="check"><input type="checkbox" checked={encoded} onChange={(e) => setEncoded(e.target.checked)} /><i className="cyan" />Encoded</label>
          <label className="check"><input type="checkbox" checked={decoded} onChange={(e) => setDecoded(e.target.checked)} /><i className="orange" />Decoded</label>
        </div>
      </nav>
      <div className="panel-content">
        <Scope original={original} decoded={decoded} encoded={encoded} pixels={pixels} avrRun={avrRun}
          onCursor={(u, hoverLine) => { setCursor({ u, line: hoverLine }); onCursor({ u, line: hoverLine }) }}
          onCursorLeave={() => onCursor(null)} onViewChange={setFrameView} redraw={redraw} viewVersion={viewVersion} />
        <div className="scope-axis"><span>{pointLabel(lineAt(frameView.start))}</span><strong>{`${(((cursor.line - 1 + cursor.u) * videoDriver.lineDurationUs) / 1000).toFixed(3)} ms · Line ${cursor.line} · ${(cursor.u * videoDriver.lineDurationUs).toFixed(2)} µs · ${frameZoneLabel} · ${cursorVoltage}`}</strong><span>{pointLabel(lineEndingAt(frameView.end))}</span></div>
      </div>
    </div>
  </section>
}
