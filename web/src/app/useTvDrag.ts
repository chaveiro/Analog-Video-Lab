import { useRef, useState, type DragEvent, type HTMLAttributes } from 'react'

/** A TV screen dragged by its header to another place in the chain. */
const TV_DRAG_TYPE = 'application/x-avl-tv'

/**
 * Dragging a TV screen by its header to another place in the chain: dropped on another screen's left half it goes
 * before it, on the right half after it; `onReorder` gets the new screen order (program ids). `ids`: the screens in
 * their current order.
 */
export function useTvDrag(ids: readonly string[], onReorder: (order: string[]) => void) {
  /** TV screen dragged by its header, and the place it would go (before / after a TV screen). */
  const [tvDrag, setTvDrag] = useState<string | null>(null)
  const [tvDrop, setTvDrop] = useState<{ id: string; after: boolean } | null>(null)
  /** The pointer went down on a header button (×, views, sound, full screen): a click, not a drag. */
  const headerButtonRef = useRef(false)

  /** Screen order with `dragged` put before / after `target` (dropped on itself: unchanged). */
  const movedOrder = (dragged: string, target: string, after: boolean) => {
    if (dragged === target) return [...ids]
    const rest = ids.filter((id) => id !== dragged)
    const index = rest.indexOf(target) + (after ? 1 : 0)
    return [...rest.slice(0, index), dragged, ...rest.slice(index)]
  }

  /** Header props of a TV screen: drag it to another place in the chain. */
  const tvHandle = (id: string): HTMLAttributes<HTMLElement> => ({
    draggable: true,
    title: 'Drag to another place in the chain (each TV is then fed by the one on its left)',
    onPointerDown: (event) => { headerButtonRef.current = (event.target as HTMLElement).closest('button, select, input') !== null },
    onDragStart: (event) => {
      // The ⠿ grip moves the whole video row (its own drag); a header button is clicked, not dragged.
      if ((event.target as HTMLElement).closest('.row-grip')) return
      if (headerButtonRef.current) {
        event.preventDefault()
        return
      }
      event.dataTransfer.setData(TV_DRAG_TYPE, id)
      event.dataTransfer.effectAllowed = 'move'
      setTvDrag(id)
    },
    onDragEnd: () => {
      setTvDrag(null)
      setTvDrop(null)
    },
  })

  /** Drop props of a TV screen: its left half puts the dragged one before it, its right half after it. */
  const tvDropZone = (id: string): HTMLAttributes<HTMLElement> => {
    const side = (event: DragEvent<HTMLElement>) => {
      const rect = event.currentTarget.getBoundingClientRect()
      return event.clientX > rect.left + rect.width / 2
    }
    return {
      onDragOver: (event) => {
        if (!tvDrag || tvDrag === id || !event.dataTransfer.types.includes(TV_DRAG_TYPE)) return
        event.preventDefault()
        const after = side(event)
        setTvDrop((current) => current?.id === id && current.after === after ? current : { id, after })
      },
      onDrop: (event) => {
        if (!tvDrag || !event.dataTransfer.types.includes(TV_DRAG_TYPE)) return
        event.preventDefault()
        const order = movedOrder(tvDrag, id, side(event))
        setTvDrag(null)
        setTvDrop(null)
        if (order.join() === ids.join()) return
        onReorder(order)
      },
    }
  }

  /** Where the dragged screen would go next to screen `id` (a line is drawn there), or null. */
  const dropSide = (id: string): 'before' | 'after' | null =>
    tvDrop?.id === id && tvDrag !== id ? (tvDrop.after ? 'after' : 'before') : null

  return { tvHandle, tvDropZone, dropSide }
}
