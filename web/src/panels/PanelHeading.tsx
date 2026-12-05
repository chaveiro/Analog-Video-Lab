import type { ReactNode } from 'react'

/** A page panel's heading, top left of its header: its icon (an icon of `icons.tsx` with `className="panel-icon"`),
 *  its name and a one-line description. */
export function PanelHeading({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return <div className="panel-heading">
    {icon}
    <div><h2>{title}</h2>{children !== undefined && <p>{children}</p>}</div>
  </div>
}
