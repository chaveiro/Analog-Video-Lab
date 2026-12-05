import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/** A page panel's heading, top left of its header: its icon (an icon of `icons.tsx` with `className="panel-icon"`),
 *  its name and a one-line description. */
export function PanelHeading({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return <div className="panel-heading">
    {icon}
    <div><h2>{title}</h2>{children !== undefined && <p>{children}</p>}</div>
  </div>
}

/** Least width a heading keeps beside the tools on one line: half the bar, at least 140 px (narrower, it would wrap
 *  or shorten with an ellipsis); a heading narrower than that on one line needs only its own width. */
const HEADING_MIN_PX = 140
const HEADING_MIN_SHARE = 0.5

/** Width an element's content takes on one line (no wrapping, no ellipsis). */
function oneLineWidth(element: HTMLElement): number {
  const width = element.style.width
  element.style.width = 'max-content'
  const natural = element.getBoundingClientRect().width
  element.style.width = width
  return natural
}

/** Width an element's content takes on one line: a container (div) adds up its children and gaps (they may be wrapped
 *  now), anything else is as wide as it is. */
function naturalWidth(element: Element): number {
  if (element.tagName !== 'DIV') return element.getBoundingClientRect().width
  const style = getComputedStyle(element)
  const children = [...element.children].filter((child) => getComputedStyle(child).display !== 'none')
  const gap = parseFloat(style.columnGap) || 0
  const frame = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'] as const
  return children.reduce((sum, child) => sum + naturalWidth(child), 0) + gap * Math.max(0, children.length - 1)
    + frame.reduce((sum, side) => sum + (parseFloat(style[side]) || 0), 0)
}

/**
 * A panel header's bar: its heading, its tools and its corner buttons (expand / maximize / full screen, close), one
 * line when the tools fit beside the heading, all centred on it. When they do not (the heading would get less than
 * half the bar), the heading and the corner buttons keep the first line (the corner top right, as on one line) and the
 * tools take the whole line below (wrapping).
 */
export function PanelBar({ corner, tools, children }: { corner: ReactNode; tools?: ReactNode; children: ReactNode }) {
  const barRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const toolsRef = useRef<HTMLDivElement>(null)
  const cornerRef = useRef<HTMLDivElement>(null)
  const [stacked, setStacked] = useState(false)
  // Measured after every render (the tools change: e.g. a menu open hides some) and on every resize.
  useLayoutEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const fit = () => {
      const toolsBox = toolsRef.current
      const cornerBox = cornerRef.current
      if (!toolsBox || !cornerBox) return setStacked(false)
      const gap = parseFloat(getComputedStyle(bar).columnGap) || 0
      const heading = headRef.current?.firstElementChild
      const wanted = Math.max(HEADING_MIN_PX, bar.clientWidth * HEADING_MIN_SHARE)
      const headingMin = heading instanceof HTMLElement ? Math.min(oneLineWidth(heading), wanted) : wanted
      setStacked(headingMin + naturalWidth(toolsBox) + naturalWidth(cornerBox) + 2 * gap > bar.clientWidth)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(bar)
    return () => observer.disconnect()
  })
  return <div ref={barRef} className={`panel-bar${stacked ? ' stacked' : ''}`}>
    <div ref={headRef} className="panel-head">{children}</div>
    {tools !== undefined && <div ref={toolsRef} className="panel-tools">{tools}</div>}
    <div ref={cornerRef} className="panel-corner">{corner}</div>
  </div>
}
