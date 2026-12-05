import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/** A page panel's heading, top left of its header: its icon (an icon of `icons.tsx` with `className="panel-icon"`),
 *  its name and a one-line description. */
export function PanelHeading({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return <div className="panel-heading">
    {icon}
    <div><h2>{title}</h2>{children !== undefined && <p>{children}</p>}</div>
  </div>
}

/** Width a heading keeps beside the tools on one line (narrower, it shortens with an ellipsis). */
const HEADING_MIN_PX = 140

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
 * line when the tools fit beside the heading, all centred on it. When they do not, the heading and the corner buttons
 * keep the first line (the corner top right, as on one line) and the tools take the whole line below (wrapping).
 */
export function PanelBar({ corner, tools, children }: { corner: ReactNode; tools?: ReactNode; children: ReactNode }) {
  const barRef = useRef<HTMLDivElement>(null)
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
      setStacked(HEADING_MIN_PX + naturalWidth(toolsBox) + naturalWidth(cornerBox) + 2 * gap > bar.clientWidth)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(bar)
    return () => observer.disconnect()
  })
  return <div ref={barRef} className={`panel-bar${stacked ? ' stacked' : ''}`}>
    <div className="panel-head">{children}</div>
    {tools !== undefined && <div ref={toolsRef} className="panel-tools">{tools}</div>}
    <div ref={cornerRef} className="panel-corner">{corner}</div>
  </div>
}
