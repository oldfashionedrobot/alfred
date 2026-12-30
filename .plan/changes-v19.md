# v19 — Capture places on any day

Capture's *Place today* box is gone. In its place, the One and Many modes end
with the same Day field the task editor has: this week's chips, a date field
past Saturday, and Clear day. No server change — `create_task` and
`create_tasks` already took any date inside the placement bounds.

- **One field, two sheets.** The editor's picker and its Clear day button are
  `DayField` in `ui.tsx` now, used by both, so the two cannot drift apart.
- **Where it sits.** After the fields and before the Add button, where the
  editor has it, so the name stays the first thing in the sheet.
- **Which button you open it from.** *Add task* opens it with Today chosen; the
  + opens it with no day, as before.
- **Bounded by the cadence being captured.** One mode follows the draft's
  cadence; Many makes one-offs, which have no far edge. A daily task shows the
  existing note instead of the field.
- **A cadence that cannot reach the chosen day.** Pick a date next month, then
  Weekly, and the date is not sent — the server would refuse it. It is dropped
  rather than cleared, so changing the cadence back restores it.
- **Many's hint** says to give the lines a cadence afterwards only when they
  land on today. On a later day that advice can backfire: a cadence that cannot
  reach the date clears it.
- **Marker mode** is unchanged: a marker is always today's.

**Fixed on the way: picking a day in the editor saved the sheet.** The picker's
chips were `<button>`s with no `type`, and inside the editor's form that is a
submit — so the first tap on a day saved and closed the sheet, with whatever else
was half-typed. They are `type="button"` now, and the day waits for Save like
every other field. Capture would have had the same bug, adding the task on the
first tap.

**Fixed on the way: the editor's limit was the saved cadence.** It was handed
`maxFor(task.cadence)`, so a one-off switched to Weekly still offered dates past
Saturday, and Save got a 409 and lost the edit. It now takes the same
`(cadence) => max` capture does, bounds the picker by the draft's cadence, and
drops a date that cadence cannot reach, by the same rule as capture.

**Not built.** A task added to a later day does not go to the top of that day:
only today has an arrangement, and later panes sort by category and name.

## Tests

Playwright: five new tests on each of the four projects — a later date from One,
a later date from Many, a cadence dropping a day it cannot reach and restoring it
when changed back, in capture and in the editor, and the editor's day waiting for
Save. The last two each fail with their fix removed. The tests that ticked or read the *Place today* box, the daily
one included, now read the chips. 652 across the four projects, up from 632. `bun test` is unchanged at 248: there is no server change.
