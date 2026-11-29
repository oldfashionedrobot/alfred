import type { ComponentProps, ReactNode } from 'react'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { TaskRow } from './TaskRow.tsx'

// --- drag reordering --------------------------------------------------------

/**
 * Today's live rows, draggable at any time by their grip.
 *
 * There is no Reorder mode. v16 had one, holding a local arrangement until you
 * closed it and freezing everything that could refetch in the meantime; since
 * v17 a drop is one gesture and saves itself, so there is nothing long-lived to
 * protect.
 *
 * The GRIP is the handle, not the row. The row is full of other gestures — the
 * tick, the edit button, and a horizontal swipe to the next pane — and a grip
 * is the only part of it that means nothing else.
 *
 * The week track locks itself while a row in it carries `data-dragging` — see
 * `.track:has(...)` in styles.css.
 */
export function DragList({
  ids,
  disabled,
  onMove,
  children,
}: {
  ids: number[]
  /** While a command is in flight, as every other row control is. */
  disabled: boolean
  onMove: (from: number, to: number) => void
  children: ReactNode
}) {
  const sensors = useSensors(
    // A short distance before a drag starts, so a tap on the grip is not read
    // as the beginning of one.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    const from = ids.indexOf(Number(active.id))
    const to = ids.indexOf(Number(over.id))
    if (from < 0 || to < 0) return
    onMove(from, to)
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={disabled}>
        {children}
      </SortableContext>
    </DndContext>
  )
}

/**
 * A `TaskRow` that can be dragged by its grip. Only the grip gets dnd-kit's
 * listeners and attributes, so the row stays a list item and everything else on
 * it keeps working as it does on a row that cannot be dragged.
 */
export function SortableTaskRow(props: Omit<ComponentProps<typeof TaskRow>, 'grip' | 'drag'>) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: props.task.id })

  // Reused as the tooltip so the visible hint is contained in the accessible
  // name (WCAG 2.5.3), the convention every icon button here follows.
  const label = `Reorder ${props.task.name}`

  return (
    <TaskRow
      {...props}
      drag={{
        ref: setNodeRef,
        style: { transform: CSS.Transform.toString(transform), transition },
        dragging: isDragging,
      }}
      grip={
        <button
          type="button"
          ref={setActivatorNodeRef}
          className="day-row-grip"
          aria-label={label}
          title={label}
          {...attributes}
          {...listeners}
        >
          <span aria-hidden="true">≡</span>
        </button>
      }
    />
  )
}
