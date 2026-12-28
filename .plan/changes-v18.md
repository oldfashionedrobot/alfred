# v18 — Markers on today's list

A **Marker** is a row on today's list that marks a point in the day: *2pm*,
*after lunch*, *school run*. You drag it between tasks so the list reads as time
boxes, and tick it off when you pass it.

It is a task with one flag, `is_marker`, not a new kind of thing. That way it
gets the tick, the grip, the saved order, putting new items on top, the editor's
archive and the completions record without any new machinery. A marker has no
time field: its name is its label, drawn as a badge on a line across the row.

This picks up the hours idea from the first v17 (`.plan/changes-v17.md` as of
7041025, reverted in 85286f3), and
differs from it in two ways. The divider is a line with the label on it, not a
full row, which is what got the original reverted. And it is a task, so it can
be ticked, where an entry stored inside the arrangement could not be.

---

## What a marker is

**One-off, today only.** A marker is created for today and belongs to today. It
cannot be placed on another day, moved, unplanned, given a cadence, or made
baseline. Tomorrow it is not shown — ticked or not — and it is never overdue. It
stays in the database, like every archived or finished task does.

**Ticked, it sinks with the done rows.** Exactly like any ticked task. The live
list then starts at the time box you are in, and the done block below keeps the
saved order, so it reads as the day so far.

**New markers land at the top** of today's list, through the same
`putOnTopOfToday` a new task uses, ready to be dragged into place.

**Never in the Backlog or the Tracker.** The Backlog is the inventory of things
to do; a marker is not one. The Tracker shows daily tasks only, and a marker is
never daily, so it is left out without a rule.

**Not counted.** The day strip's count is tasks still to do, so markers are left
out of it.

**Known edge, accepted: a timezone change can move a marker.** Its date is
today in the zone it was made in. Change zones in Settings so that date becomes
tomorrow, and the marker shows on tomorrow's pane, with Move and Unplan buttons
the server refuses, and counted in that pane's number on the strip. Rare, and
it heals the next day. Excluding markers from the
panes would take a clause in `buildUpcoming` and another in `lastPlaced`.

---

## Decisions

**A flag on `tasks`, not somewhere else.** The mechanics for a today-only task
did not exist: the closest thing, a one-off placed today, shows in the Backlog's
*Any time* group, turns overdue the next day if unticked, and can be moved to
another day. One boolean column closes all three, each with a single clause
where the rule already lives. Rejected:

| | |
|---|---|
| Entries in `days.task_order`, as the reverted v17 did | cannot be ticked without inventing state inside the arrangement |
| A `markers` table | a second copy of the tick, order, drag, edit and archive paths |
| A `kind` enum instead of a boolean | one other kind would exist; `is_marker` matches `is_baseline` |

**Its own command, `create_marker { name }`.** Not `create_task` with a flag:
that would mean `create_task` validating which of its other five fields a marker
may not carry. A marker has a name and nothing else, so its command takes a name
and nothing else, and writes the rest itself: today's date, no cadence, not
baseline. Commands map one-to-one to gestures, and this is a different gesture.

**The marker flag is set once.** `update_task` already refuses `is_marker`, by
leaving it off its `onlyFields` list, so a task cannot become a marker or stop
being one, and nothing is added for that. On a marker, `update_task` narrows to
`name` alone.

**A marker from an earlier day cannot be ticked or lose its date.** No refetch
happens when the app comes back to the foreground, so a phone left open overnight
still shows yesterday's marker. `complete` refuses one not dated today — its
completion would be dated today and pull it back onto today's list — and
`update_task` skips the clearing of a date that has fallen behind its bound,
which a marker's date always does once its day has passed.

**`place` and `unplan` refuse a marker even though no screen offers them for
one.** The Backlog leaves markers out, they are never on a future pane, and
today's picker appears only on overdue rows. The refusal is two lines and
follows the codebase's rule that limits are enforced, not just described.

**Adding is a third mode in capture.** The One / Many switch becomes One / Many
/ Marker, and its group label changes from *How many* to *What to add*, since a
marker is not a count. Marker mode is one field, a label, with no *Place today*
box — it is always today, including when capture was opened from the backlog
button.

**Editing is a small sheet of its own.** The ✎ on a marker row opens a sheet
with the label and Archive, rather than the task editor with five fields
switched off. Renaming stays because typos and shifting times are likely, and
archiving and re-adding means dragging the new marker back into place. Capture's
Marker mode and this sheet each have their own field; one input is not worth a
shared component.

---

## Server

| | |
|---|---|
| `schema.ts` | `is_marker` boolean, not null, default false |
| migration | `0006_mixed_white_tiger`: `ALTER TABLE tasks ADD is_marker integer DEFAULT false NOT NULL` |
| `period.ts` `isOverdue` | false for a marker. It is the one overdue rule, so today's membership, the Backlog and `reset_overdue` all follow. |
| `commands.ts` `create_marker` | `onlyFields(['name'])`; inserts with `planned_date = now`, `cadence = null`; then `putOnTopOfToday` |
| `commands.ts` `place`, `unplan` | refuse a marker with `Rejected` (409) |
| `commands.ts` `update_task` | on a marker, `onlyFields(['id', 'name'])` |
| `views/day.ts` | `DayTask.is_marker`. Membership needs no change: a marker is a member on its own date through `effective_date === today`, and on no other day once it cannot be overdue. |
| `views/todo.ts` | leaves markers out |
| `views/history.ts` | nothing. Columns are daily tasks only. A marker's completion counts toward the earliest-record date, which is harmless. |

**The migration and the reverted Notes table.** Production still has
`0006_real_venom` (the `notes` table) applied from the reverted v18. Drizzle
applies every migration dated after the last one it ran
(`node_modules/drizzle-orm/libsql/migrator.js`), and this one is dated after
`real_venom` (`when` 1792080448324, 15 October), so it applies. The
`DEFAULT false NOT NULL` form is what drizzle-kit already generated for
`is_baseline`.

If Notes returns, its migration should be regenerated with `CREATE TABLE IF NOT
EXISTS`, which does nothing on a production database that already has the
table. That replaces the revert commit's instruction to reuse `0006_real_venom`
as it was, but only if Notes comes back with the same table: a changed
definition would be silently skipped in production and needs its own migration.

**Checked against a copy of production.** The machine's replica and its WAL
(`/data/alfred.db` and `alfred.db-wal` — most of the data is in the WAL) were
copied down with `fly ssh sftp get` and migrated by `initDb` with `DB_PATH`
pointing at the copy and no Turso variables, so nothing synced. It went from
seven applied migrations to eight, `real_venom` and the `notes` table untouched,
and all 153 tasks read `is_marker` false. The local database did the same, six
to seven. The copy was deleted afterwards.

---

## Client

| | |
|---|---|
| `TaskRow.tsx` | one branch, in `TaskName`: on a marker, the name becomes a line across the row with the name in a badge on it, and there is no cadence word. Grip, tick and ✎ stay as they are — a separate row component would need its own sortable wrapper too. |
| `day.css` | `.day-marker`: the line and the badge. The badge wraps like a name does, so a long label cannot widen the page, and the line after it never shrinks away. Ticked, the line and badge dim rather than strike through, which would draw a second line across the first. |
| `CaptureSheet.tsx` | the Marker mode, and the group's new label |
| `MarkerEditor.tsx` (new) | the rename sheet: label, Save, Archive behind the existing `Confirm` |
| `Day.tsx` | the ✎ on a marker opens `MarkerEditor`; the strip count leaves markers out |
| `shared/types.ts` | `DayTask.is_marker`. `TodoTask` and `EditableTask` are unchanged — neither ever holds a marker. |

**Accessibility.** The tick keeps the suite's `Complete <name>` / `Untick
<name>` convention. The row says it is a marker in visually hidden text before
the badge, so a screen reader hears *"Marker: 2pm"* rather than a bare *"2pm"*.

---

## Tests

| | |
|---|---|
| `commands.test.ts` | `create_marker` places on today and on top; refuses any field but `name`; `place` and `unplan` refuse a marker; `update_task` on a marker takes `name` only and refuses `is_marker` everywhere; `reset_overdue` leaves yesterday's marker alone |
| `views.test.ts` | a marker is on today's list and not in the Backlog; the day after, ticked or not, it is neither on the list, in the Backlog nor overdue; ticked, it sinks with the done rows |
| `isolation.test.ts` | `create_marker` stamps the user |
| `day.spec.ts` | add a marker from capture's button, with no *Place today* box; it renders as a line with a badge; it is absent from the Backlog and the strip's count; drag it; tick it and it sinks; rename it; archive it |

`bun test`: 248, up from 237. Each new server rule was removed in turn — the
overdue clause, the Backlog filter, the refusals in `place`, `unplan` and
`complete`, the `update_task` narrowing, keeping a past marker's date on rename,
and putting a marker on top — and each removal failed at least one test.

Playwright: 632 across the four projects, up from 620 — three new tests. On
Chrome, 308 passed and 8 were skipped by the existing date gates.

The browser tests make markers through `create_marker` over HTTP rather than the
seeding helper, so `e2e/seed-cli.ts` is untouched. The one case that needs a
marker dated yesterday — gone today, not overdue — is a unit test, which writes
the row directly.

`architecture.md` gains `is_marker` in the data model, `create_marker` in the
commands, and a paragraph on markers under To do.

---

## Not in this plan

- **A time on the marker.** The name carries it. A real time — a *now* line,
  past boxes dimming — needs the hour stored and the clock read on the client,
  and can come later if the label proves not to be enough.
- **Daily markers** that come back every morning. One-off first; repeating time
  boxes need rules to keep them out of the Tracker's columns and the Backlog's
  Daily group.
- **Cleaning up old markers.** The table is kilobytes.
