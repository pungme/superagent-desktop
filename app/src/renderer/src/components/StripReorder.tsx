/**
 * The project strip's icons, in the person's order: drag one up or down (others make room, a dashed
 * slot shows where it lands, Esc puts it back), or ⌥↑ / ⌥↓ on a focused icon. A press that moves
 * less than 5 px stays a click. Only the order changes: what is open stays open.
 */
import { useState } from 'react'
import { createPortal } from 'react-dom'
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Modifier
} from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import './strip-reorder.css'

export interface StripItem {
  id: string
  /** What is carried under the pointer. */
  glyph: React.ReactNode
  button: React.ReactNode
}

const upAndDownOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 })
const SLIDE = { duration: 160, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
const still = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

function Slot({
  item,
  onStep
}: {
  item: StripItem
  onStep: (id: string, by: 1 | -1) => void
}): React.JSX.Element {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
    id: item.id,
    transition: still() ? null : SLIDE
  })
  return (
    <div
      ref={setNodeRef}
      className={`strip-slot${isDragging ? ' landing' : ''}`}
      data-strip-slot={item.id}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...listeners}
      onKeyDown={(e) => {
        if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        e.preventDefault()
        e.stopPropagation()
        const slot = e.currentTarget
        onStep(item.id, e.key === 'ArrowUp' ? -1 : 1)
        // Moving a node can drop its focus.
        requestAnimationFrame(() => slot.querySelector('button')?.focus())
      }}
    >
      {item.button}
    </div>
  )
}

export function StripReorder({
  items,
  onMove
}: {
  items: StripItem[]
  /** `to`: the place among `items`. */
  onMove: (id: string, to: number) => void
}): React.JSX.Element {
  const [held, setHeld] = useState<string | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const ids = items.map((i) => i.id)
  const carried = items.find((i) => i.id === held)
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[upAndDownOnly]}
      autoScroll={{ threshold: { x: 0, y: 0.15 } }}
      onDragStart={({ active }) => setHeld(String(active.id))}
      onDragCancel={() => setHeld(null)}
      onDragEnd={({ active, over }) => {
        setHeld(null)
        if (over) onMove(String(active.id), ids.indexOf(String(over.id)))
      }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {items.map((item) => (
          <Slot
            key={item.id}
            item={item}
            onStep={(id, by) => onMove(id, ids.indexOf(id) + by)}
          />
        ))}
      </SortableContext>
      {createPortal(
        <DragOverlay dropAnimation={still() ? null : SLIDE} modifiers={[upAndDownOnly]}>
          {carried && <div className="strip-ghost">{carried.glyph}</div>}
        </DragOverlay>,
        document.body
      )}
    </DndContext>
  )
}
