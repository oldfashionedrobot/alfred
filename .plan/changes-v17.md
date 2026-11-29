# v17 — Arrange today directly

Three changes to today's list, and nothing else. No migration, no new
dependency.

1. Baseline stops deciding where a task sorts.
2. Rows are dragged by a grip at any time; Reorder mode is gone.
3. Something new on today's list arrives at the top.

---

## Baseline is a mark, not a position

Its tint, weight and colour already set a baseline task apart, so the band that
hoisted it above everything else goes — on today's list, the panes ahead, the
Backlog's groups and the Tracker's columns. One comparison served all four, and
keeping baseline-first on some screens would have meant two.

| Removed | |
|---|---|
| `sortTasks`'s baseline comparison | done → arrangement → category → name |
| `byBaselineCategoryName` | renamed `byCategoryName`: category, then name |
| The 2px rule between the bands | `dividerAt`, `bandStart`, `.day-row--band-start` |
| *"Sorts to the top."* | the Baseline hint in the task fields |

---

## Drag by the grip, with no mode

Each live row on today's list has a ≡ grip on its left edge, as in a Keep
checklist. The grip is the only handle: the row also carries the tick, the edit
button and the horizontal swipe between panes, and only the grip means nothing
else. Done rows keep an empty grip slot so the ticks line up, and are not
draggable — they sink, as before.

**A drop saves itself.** `orderIds` remains the one arrangement the client holds,
but only from the drop until the refetch lands, so the row does not snap back for
a round trip. A failed save snaps back with a notice; there is no longer a pile
of unsaved work on screen to keep.

**What went with the mode.** The Reorder / Done reordering button, its hint, the
two per-band drag contexts and their plumbing (`bands`, `reorderBand`,
`moveWithinBand`), `DragRow`, and the freeze on the mood button, the day strip,
Add task, the Backlog and the editor. That freeze protected a long-lived local
arrangement from refetches, and there is no long-lived arrangement now.
`DragBand.tsx` is `DragList.tsx`: one context, and a `SortableTaskRow` that hands
`TaskRow` its grip.

**Move to top and Send to bottom are gone.** They lived in Reorder mode; on every
row they would cost two more 44px buttons on a 390px screen, and Keep has no
equivalent. Dragging near the screen edge scrolls the page, and the keyboard
still reorders (Space, arrows, Space).

**What still holds.** Grips are disabled while a command is in flight, as every
other row control is. The week track is locked only while a drag is in progress —
a dnd-kit drag inside a snapping scroller is what cost two wrong fixes in v4. The
lock is `.track:has(.day-row[data-dragging])`, read off the dragged row itself;
the `locked` prop on `Track` and the drag state that fed it are gone.

---

## New on today goes on top

`create_task` and `create_tasks` put the ids they create at the front of today's
`days.task_order` when the task lands on today's list: placed today, or daily. On
a day nobody arranged, everything else stays unlisted and keeps its
category-then-name order below.

- A pasted batch keeps its typed order. The ids are sorted ascending rather than
  trusted from `RETURNING`, whose row order SQLite does not promise.
- Not in a transaction with the insert (libSQL would need a separate handle; see
  `resetOverdue`). If the order write fails, the task exists and sits at the
  bottom — where it went before v17.

**Not built:** a backlog task moved onto today with the day picker still falls
below the arrangement. You asked about new items.

---

## Tests

`bun test`: 231. Fourteen baseline-order assertions now assert the opposite rather
than being deleted, and five new ones cover a new task on top — above an
arrangement, on an unarranged day, daily, a pasted batch in typed order, and a
task not on today leaving the order alone.

Playwright: 620 across the four projects. The Reorder tests drive the grip
instead of the mode; the three divider tests and the reorder-freeze test are
gone; the track-lock test lifts and cancels a drag, and is no longer gated on the
weekday. *Add task* and *Many* now assert the new rows are on top, in order.
