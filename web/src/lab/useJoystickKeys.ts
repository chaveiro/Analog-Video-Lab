import { useEffect, useMemo, useRef } from 'react'
import { labKeys, type LabConfig } from './labConfig'

/** Elements that keep their keys: form fields, editable text, sliders (the scope's knobs). */
const keepsKeys = (target: EventTarget | null) => target instanceof HTMLElement
  && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.closest('[role="slider"]') !== null)

/**
 * The keyboard as the lab's virtual joystick: the keys of the loaded firmware's keymaps (`labKeys`) held down are sent
 * as control bits (`setControls`) whenever they change. Mapped keys do not scroll the page; form fields and sliders keep
 * their keys, and every key is released when the page loses focus or the firmware changes.
 */
export function useJoystickKeys(lab: LabConfig | null, setControls: (controls: number) => void) {
  const keys = useMemo(() => lab ? labKeys(lab) : new Map<string, number>(), [lab])
  const setRef = useRef(setControls)
  useEffect(() => { setRef.current = setControls })

  useEffect(() => {
    if (keys.size === 0) return
    const held = new Set<string>()
    let controls = 0
    const update = () => {
      let next = 0
      for (const code of held) next |= 1 << (keys.get(code) ?? 0)
      if (next === controls) return
      controls = next
      setRef.current(next)
    }
    const down = (event: KeyboardEvent) => {
      if (!keys.has(event.code) || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || keepsKeys(event.target)) return
      event.preventDefault()
      held.add(event.code)
      update()
    }
    const up = (event: KeyboardEvent) => {
      if (!held.delete(event.code)) return
      event.preventDefault()
      update()
    }
    const release = () => {
      held.clear()
      update()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', release)
      release()
    }
  }, [keys])
}
