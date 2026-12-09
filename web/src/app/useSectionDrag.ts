import { useEffect, useRef, useState, type DragEvent, type HTMLAttributes } from 'react'
import type { PanelChrome } from '../panels/panelChrome'
import { DEFAULT_SECTION_ORDER, LINK_LAYOUT, type SectionId } from './pageLink'

/** Page sections the user can reorder by dragging their header (the video row by its grip). */
const SECTION_DRAG_TYPE = 'application/x-pal-lab-section'

/** Move `dragged` to drop slot `slot` of the shown sections (slot i = before shown[i], the last one = at the end);
 *  closed sections keep their place in the order. */
function moveToSlot(order: SectionId[], shown: SectionId[], dragged: SectionId, slot: number): SectionId[] {
  const before = shown.slice(slot).find((id) => id !== dragged)
  const rest = order.filter((id) => id !== dragged)
  const index = before ? rest.indexOf(before) : rest.length
  return [...rest.slice(0, index), dragged, ...rest.slice(index)]
}

/**
 * The page sections' order and their dragging: a section is dragged by its header and dropped in a slot (the gap
 * before each shown section and after the last), or on a section (its upper half: before it, lower half: after it).
 * `open`: which sections are shown.
 */
export function useSectionDrag(open: Readonly<Record<SectionId, boolean>>) {
  const [sectionOrder, setSectionOrder] = useState<SectionId[]>(LINK_LAYOUT ?? DEFAULT_SECTION_ORDER)
  /** Section being dragged by its header, and the drop slot under the pointer (see `moveToSlot`). */
  const [dragging, setDragging] = useState<SectionId | null>(null)
  const [dropSlot, setDropSlot] = useState<number | null>(null)

  /** Sections on the page, in order; a drop slot (gap) sits before each one and after the last. */
  const shown = sectionOrder.filter((id) => open[id])
  /** A slot right before or after the dragged section would not move it. */
  const movesTo = (slot: number) => dragging !== null && shown[slot] !== dragging && shown[slot - 1] !== dragging
  const dropAt = (slot: number | null) => {
    if (dragging && slot !== null && movesTo(slot)) setSectionOrder((order) => moveToSlot(order, shown, dragging, slot))
    setDragging(null)
    setDropSlot(null)
  }
  const dropAtRef = useRef(dropAt)
  useEffect(() => { dropAtRef.current = dropAt })
  // Released away from the slots and sections (e.g. below the last slot): the highlighted slot still takes it.
  useEffect(() => {
    if (!dragging) return
    const onDragOver = (event: globalThis.DragEvent) => {
      if (event.dataTransfer?.types.includes(SECTION_DRAG_TYPE)) event.preventDefault()
    }
    const onDrop = (event: globalThis.DragEvent) => {
      if (event.defaultPrevented) return
      event.preventDefault()
      dropAtRef.current(dropSlot)
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [dragging, dropSlot])

  /** Drag-over / drop handlers for slot `slot` (a function: a section's slot depends on the pointer's half). */
  const slotEvents = (slotOf: (event: DragEvent<HTMLElement>) => number): HTMLAttributes<HTMLElement> => ({
    onDragOver: (event) => {
      if (!dragging || !event.dataTransfer.types.includes(SECTION_DRAG_TYPE)) return
      event.preventDefault()
      const slot = slotOf(event)
      setDropSlot(movesTo(slot) ? slot : null)
    },
    onDrop: (event) => {
      if (!dragging) return
      event.preventDefault()
      dropAt(slotOf(event))
    },
  })

  /** Header props that make a section draggable. */
  const dragHandle = (id: SectionId): HTMLAttributes<HTMLElement> => ({
    draggable: true,
    title: 'Drag to move this panel up or down',
    onDragStart: (event) => {
      event.dataTransfer.setData(SECTION_DRAG_TYPE, id)
      event.dataTransfer.effectAllowed = 'move'
      setDragging(id)
    },
    onDragEnd: () => {
      setDragging(null)
      setDropSlot(null)
    },
  })

  /** Props of the gap before shown section `slot`: shows a line where the dragged section can go. */
  const dropSlotProps = (slot: number): HTMLAttributes<HTMLDivElement> => ({
    className: `drop-slot${movesTo(slot) ? ' possible' : ''}${dropSlot === slot ? ' target' : ''}`,
    ...slotEvents(() => slot),
  })

  /** Section props: dropping on a section's upper half puts the dragged one before it, on the lower half after it. */
  const dropZone = (id: SectionId, className: string): HTMLAttributes<HTMLElement> => ({
    className,
    ...slotEvents((event) => {
      const rect = event.currentTarget.getBoundingClientRect()
      return shown.indexOf(id) + (event.clientY > rect.top + rect.height / 2 ? 1 : 0)
    }),
  })

  /** Drop zone, drag handle and close action of a movable panel. */
  const chrome = (id: SectionId, className: string, onClose: () => void): PanelChrome => ({
    sectionProps: dropZone(id, className),
    headerProps: dragHandle(id),
    onClose,
  })

  return { sectionOrder, setSectionOrder, shown, dragHandle, dropZone, dropSlotProps, chrome }
}
