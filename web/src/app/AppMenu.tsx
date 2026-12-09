import { useEffect, useRef, useState, type ReactNode } from 'react'

/** One entry of the ☰ menu: an action, or an on / off setting (`checked`). */
export type MenuItem = { label: string; icon: ReactNode; onSelect: () => void; checked?: boolean; title?: string; separated?: boolean }

/** The ☰ menu: a button and its popup; it closes after a choice, on an outside click or on Escape. */
export function AppMenu({ items }: { items: readonly MenuItem[] }) {
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])
  return <div className="app-menu" ref={menuRef}>
    <button className="config-menu" aria-label="Menu" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>☰</button>
    {open && <div className="menu-popup" role="menu">
      {items.map((item) => <button key={item.label} role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked}
        className={item.separated ? 'menu-separated' : undefined} title={item.title}
        onClick={() => { item.onSelect(); setOpen(false) }}>{item.icon}{item.label}</button>)}
    </div>}
  </div>
}
