import { useState } from 'react'
import type { DayTask } from '../../../shared/types.ts'
import { Confirm, Sheet } from '../../ui.tsx'

/**
 * The edit sheet for a marker: its label, and Archive.
 *
 * Not the task editor with five fields switched off. A marker has a name and
 * nothing else, and `update_task` refuses anything more for one. Renaming is
 * here because labels are typed fast and times shift; archiving and re-adding
 * would mean dragging the new marker back into place.
 */
export function MarkerEditor({
  marker,
  locked,
  onClose,
  onSave,
  onArchive,
}: {
  marker: DayTask
  locked: boolean
  onClose: () => void
  onSave: (name: string) => void
  onArchive: () => void
}) {
  const [name, setName] = useState(marker.name)
  const valid = name.trim() !== ''

  return (
    <Sheet title="Edit marker" onClose={onClose}>
      <form
        className="form form--stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) onSave(name)
        }}
      >
        <label className="field">
          <span className="field-label">Label</span>
          <input
            className="input"
            value={name}
            autoFocus
            aria-label="Marker label"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <button className="btn btn--primary" type="submit" disabled={!valid || locked}>
          Save
        </button>
      </form>

      <div className="todo-archive">
        <Confirm
          label="Archive marker"
          question="It leaves today’s list. There is no delete."
          confirmLabel="Archive"
          disabled={locked}
          onConfirm={onArchive}
        />
      </div>
    </Sheet>
  )
}
