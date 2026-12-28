import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { isCadence, isHexColor, isISODate, type Cadence, type ISODate } from '../shared/types.ts'
import type { DB } from './db.ts'
import { BadRequest, NotFound, Rejected } from './errors.ts'
import { completionForPeriod, isOverdue } from './period.ts'
import { completions, days, moods, tasks, type TaskRow } from './schema.ts'
import { today, type Viewer } from './today.ts'
import { loadCurrentCompletions, placementMax } from './views/completions.ts'
import { parseTaskOrder } from './views/day.ts'

/**
 * Every named command. Commands map 1:1 to gestures in the views.
 *
 * On success a command returns nothing — the route replies { ok: true } and the
 * client refetches the view it is on. On failure, throw BadRequest / NotFound /
 * Rejected from ./errors.ts.
 *
 * This is the only place untrusted data enters the system, so every field is
 * checked for presence AND type before it reaches a statement.
 *
 * EVERY COMMAND IS SCOPED TO A USER. `loadTask` is the only way a command gets
 * a task by id, and it filters on user_id — so acting on somebody else's task is
 * a 404, not a silent success. Commands that write without reading first
 * (create, the day record) stamp the user on the way in.
 *
 * Day:          complete, uncomplete, place, unplan, reset_overdue
 * Tasks:        create_task, create_tasks, create_marker, update_task, archive_task
 * Day record:   set_mood, set_log, set_task_order
 * Tracker:      set_completion
 *
 * `set_completion` is the ONE command that accepts a date, and it is narrow on
 * every side: daily tasks only, never a day that has not happened, and reachable
 * from the Tracker grid alone. Everything else still lands on the viewer's today
 * because it has no way to say otherwise — see `complete` for why that is
 * enforced rather than described.
 *
 * There are no mood-management commands. The mood set is seeded on first run and
 * edited in the database rather than through the app.
 * `set_mood` records the day's mood and is the only mood command there is.
 */
export async function runCommand(
  db: DB,
  viewer: Viewer,
  name: string,
  body: unknown,
): Promise<void> {
  const b = asObject(body)
  const userId = viewer.id

  /*
   * The clock is read ONCE per command, here, and passed down.
   *
   * Not tidiness: `uncomplete` used to read it twice in one call path, and two
   * reads either side of midnight would delete a completion for a day the check
   * never considered. One date per request cannot disagree with itself.
   */
  const now = today(viewer.timezone)

  switch (name) {
    // --- Day --------------------------------------------------------------
    case 'complete':
      return complete(db, userId, now, b)
    case 'uncomplete':
      return uncomplete(db, userId, now, b)
    case 'place':
      return place(db, userId, now, b)
    case 'unplan':
      return unplan(db, userId, b)
    case 'reset_overdue':
      return resetOverdue(db, userId, now, b)

    // --- Tasks ------------------------------------------------------------
    case 'create_task':
      return createTask(db, userId, now, b)
    case 'create_tasks':
      return createTasks(db, userId, now, b)
    case 'create_marker':
      return createMarker(db, userId, now, b)
    case 'update_task':
      return updateTask(db, userId, now, b)
    case 'archive_task':
      return archiveTask(db, userId, b)

    // --- Day record -------------------------------------------------------
    case 'set_mood':
      return setMood(db, userId, now, b)
    case 'set_log':
      return setLog(db, userId, now, b)
    case 'set_task_order':
      return setTaskOrder(db, userId, now, b)

    // --- Tracker ----------------------------------------------------------
    case 'set_completion':
      return setCompletion(db, userId, now, b)

    default:
      // 400, not 404: the path /api/commands/<name> exists, the name in it is a
      // malformed request. There is no per-command resource to be missing.
      throw new BadRequest(`unknown command '${name}'`)
  }
}

// ---------------------------------------------------------------------------
// Field validation. A missing or wrong-typed field is always a BadRequest;
// nothing below ever coerces.
// ---------------------------------------------------------------------------

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequest('body must be a JSON object')
  }
  return body as Record<string, unknown>
}

/**
 * What makes `reset_overdue`'s
 * no-arguments rule enforceable rather than aspirational: a client typo is a
 * visible 400 instead of a field silently ignored.
 */
function onlyFields(b: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(b)) {
    if (!allowed.includes(key)) throw new BadRequest(`unexpected field '${key}'`)
  }
}

function reqId(b: Record<string, unknown>, key: string): number {
  const v = b[key]
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
    throw new BadRequest(`${key} must be a positive integer`)
  }
  return v
}

function reqName(b: Record<string, unknown>, key: string): string {
  const v = b[key]
  if (typeof v !== 'string') throw new BadRequest(`${key} must be a string`)
  const trimmed = v.trim()
  if (trimmed === '') throw new BadRequest(`${key} must not be empty`)
  return trimmed
}

function reqBoolean(b: Record<string, unknown>, key: string): boolean {
  const v = b[key]
  if (typeof v !== 'boolean') throw new BadRequest(`${key} must be true or false`)
  return v
}

function reqDate(b: Record<string, unknown>, key: string): ISODate {
  const v = b[key]
  if (!isISODate(v)) throw new BadRequest(`${key} must be a date in YYYY-MM-DD form`)
  return v
}

/** null is a legitimate value — it means one-off. */
function reqCadenceOrNull(b: Record<string, unknown>, key: string): Cadence | null {
  const v = b[key]
  if (v === null) return null
  if (!isCadence(v)) throw new BadRequest(`${key} must be one of day, week, month, quarter, year`)
  return v
}

/** Trimmed free text, or null. An empty string is null — there is no third state. */
function reqTextOrNull(b: Record<string, unknown>, key: string): string | null {
  if (b[key] === null) return null
  if (typeof b[key] !== 'string') throw new BadRequest(`${key} must be a string or null`)
  const t = b[key].trim()
  return t === '' ? null : t
}

function reqColorOrNull(b: Record<string, unknown>, key: string): string | null {
  if (b[key] === null) return null
  if (!isHexColor(b[key])) throw new BadRequest(`${key} must be a '#rrggbb' colour`)
  return b[key]
}

function reqDateOrNull(b: Record<string, unknown>, key: string): ISODate | null {
  if (b[key] === null) return null
  return reqDate(b, key)
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

/**
 * The one place a task is fetched by id, and therefore the one place ownership
 * is enforced for every command that takes a task_id.
 *
 * Another user's task is NOT FOUND rather than forbidden: a 403 would confirm
 * the id exists, and there is nothing a caller can do with that but enumerate.
 */
async function loadTask(db: DB, userId: number, id: number): Promise<TaskRow> {
  const task = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, id), eq(tasks.user_id, userId)))
    .get()
  if (!task) throw new NotFound(`no task ${id}`)
  return task
}

async function completionsFor(db: DB, taskId: number) {
  return await db.select().from(completions).where(eq(completions.task_id, taskId)).all()
}

async function loadMoodSlug(db: DB, slug: string): Promise<string> {
  const found = await db.select({ slug: moods.slug }).from(moods).where(eq(moods.slug, slug)).get()
  if (!found) throw new NotFound(`no mood '${slug}'`)
  return found.slug
}

// ---------------------------------------------------------------------------
// Day
// ---------------------------------------------------------------------------

/**
 * The everyday tick, and IT CANNOT NAME A DAY.
 *
 * `complete` and `uncomplete` both call `onlyFields(b, ['task_id'])`, which is
 * what makes same-day recording structural rather than a rule the client is
 * trusted to follow: a date sent here is a 400, so no client bug and no client
 * cleverness moves a tick off today, and it stays that way without anybody
 * remembering to keep it that way.
 *
 * `set_completion` deliberately OVERLAPS this on today rather than replacing it.
 * Folding the two together would hand the everyday tick a date parameter, which
 * is the one thing this rule exists to prevent — so the Tracker's top row and
 * the To do list both mark today done, by different commands, and only one of
 * them is capable of naming any other day.
 */
async function complete(
  db: DB,
  userId: number,
  now: ISODate,
  b: Record<string, unknown>,
): Promise<void> {
  onlyFields(b, ['task_id'])
  const task = await loadTask(db, userId, reqId(b, 'task_id'))
  if (!task.active) throw new Rejected('that task is archived')
  // A screen left open overnight still shows yesterday's marker. Ticked, its
  // completion would be dated today and pull it onto today's list as a done row.
  if (task.is_marker && task.planned_date !== now) {
    throw new Rejected('that marker was for another day')
  }

  // The (task_id, completed_on) key absorbs a double tap — a repeat is a
  // no-op, never an error.
  await db
    .insert(completions)
    .values({ task_id: task.id, completed_on: now })
    .onConflictDoNothing()
    .run()
}

async function uncomplete(
  db: DB,
  userId: number,
  now: ISODate,
  b: Record<string, unknown>,
): Promise<void> {
  onlyFields(b, ['task_id'])
  const task = await loadTask(db, userId, reqId(b, 'task_id'))

  // NOT necessarily today's row: unticking a weekly task on Wednesday that was
  // completed Tuesday must delete Tuesday's, since that is the row making it
  // appear complete.
  const row = completionForPeriod(task, await completionsFor(db, task.id), now)
  if (!row) return // already not done — the asked-for end state

  await db
    .delete(completions)
    .where(
      and(eq(completions.task_id, row.task_id), eq(completions.completed_on, row.completed_on)),
    )
    .run()
}

/**
 * The bound on a `planned_date`, wherever one is written.
 *
 * THIS WEEK UNION THE TASK'S OWN PERIOD. The period half is what makes a
 * placement mean anything: `planned_date` names a day INSIDE the current period.
 * Outside it, `effectiveDate` (backward-only) would never roll the date back, so
 * the task would sit un-overdue, un-unplaced and un-done while its obligation
 * went unmet, invisibly, every period until the date arrived.
 *
 * It lived in `place` alone until v16, which is to say three of the four
 * commands that write the column did not apply it: `create_task`,
 * `create_tasks` and `update_task` took any valid date through `reqDateOrNull`.
 * A weekly task could be given a date six months out through the editor's save
 * and would sit there, and v16's paging is what would finally have drawn it —
 * on a pane its own cadence can never reach.
 *
 * Unreachable through the interface, like every other rejection here. The client
 * bounds the picker from the same `placement` the views ship; this is what makes
 * the interface being wrong a visible error rather than a silent bad write.
 */
function placementFits(now: ISODate, cadence: Cadence | null, date: ISODate | null): boolean {
  // A daily task never holds a date at all; its callers null the column out.
  if (date === null || cadence === 'day') return true
  if (date < now) return false
  // null is a one-off: its period never ends, so there is no far edge to hit.
  const max = placementMax(now, cadence)
  return max === null || date <= max
}

/** The same rule as a rejection, for the commands that are being ASKED for a date. */
function checkPlacement(now: ISODate, cadence: Cadence | null, date: ISODate | null): void {
  if (placementFits(now, cadence, date)) return
  if (date !== null && date < now) throw new Rejected('cannot place before today')
  throw new Rejected(`cannot place beyond ${placementMax(now, cadence)}`)
}

async function place(
  db: DB,
  userId: number,
  now: ISODate,
  b: Record<string, unknown>,
): Promise<void> {
  onlyFields(b, ['task_id', 'date'])
  const id = reqId(b, 'task_id')
  const date = reqDate(b, 'date')
  const task = await loadTask(db, userId, id)

  if (!task.active) throw new Rejected('that task is archived')
  if (task.cadence === 'day') throw new Rejected('daily tasks are never placed')
  if (task.is_marker) throw new Rejected('a marker stays on the day it was made')

  // The same derivation the views ship as `placement`, so the picker and this
  // rejection cannot disagree — which is the whole reason the server ships the
  // bound at all.
  checkPlacement(now, task.cadence, date)

  await db.update(tasks).set({ planned_date: date }).where(eq(tasks.id, task.id)).run()
}

async function unplan(db: DB, userId: number, b: Record<string, unknown>): Promise<void> {
  onlyFields(b, ['task_id'])
  const task = await loadTask(db, userId, reqId(b, 'task_id'))
  if (task.is_marker) throw new Rejected('a marker stays on the day it was made')
  await db.update(tasks).set({ planned_date: null }).where(eq(tasks.id, task.id)).run()
}

/**
 * Takes no arguments — the overdue set is computed here, never sent. v1 had the
 * client send ids, which meant acting on a view rendered seconds earlier.
 *
 * The read and the clear are one transaction so the set cleared is exactly the
 * set computed.
 */
async function resetOverdue(
  db: DB,
  userId: number,
  now: ISODate,
  b: Record<string, unknown>,
): Promise<void> {
  onlyFields(b, [])

  // No transaction, and it does not need one.
  //
  // Under bun:sqlite this was wrapped in `db.transaction(...)`, on the reasoning
  // that a partial failure would leave the board half-cleared. That reasoning
  // also relied on bun:sqlite being ONE synchronous connection, so statements
  // issued through `db` inside the callback landed in the same BEGIN/COMMIT.
  // Neither holds on libSQL: the driver is async, and a transaction hands back
  // its own handle that `db` statements would bypass.
  //
  // What actually protects the board is that the clearing is a SINGLE statement
  // — one UPDATE over an id list — which is atomic on its own. The reads before
  // it only choose the ids; the app has one writer, so there is no interleaving
  // to guard against.
  const candidates = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.user_id, userId), eq(tasks.active, true), isNotNull(tasks.planned_date)))
  if (candidates.length === 0) return

  // The one implementation of this grouping, bounded to the current period.
  const byTask = await loadCurrentCompletions(db, candidates, now)
  const overdue = candidates
    .filter((t) => isOverdue(t, byTask.get(t.id) ?? [], now))
    .map((t) => t.id)
  if (overdue.length === 0) return

  await db.update(tasks).set({ planned_date: null }).where(inArray(tasks.id, overdue))
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

/** The `+` on Day. One field, deliberately. */
async function createTask(
  db: DB,
  userId: number,
  now: ISODate,
  b: Record<string, unknown>,
): Promise<void> {
  onlyFields(b, ['name', 'is_baseline', 'cadence', 'planned_date', 'color', 'category'])
  const name = reqName(b, 'name')
  const is_baseline = 'is_baseline' in b ? reqBoolean(b, 'is_baseline') : false
  const cadence = 'cadence' in b ? reqCadenceOrNull(b, 'cadence') : null
  const planned = 'planned_date' in b ? reqDateOrNull(b, 'planned_date') : null
  const color = 'color' in b ? reqColorOrNull(b, 'color') : null
  const category = 'category' in b ? reqTextOrNull(b, 'category') : null
  checkPlacement(now, cadence, planned)

  const made = await db
    .insert(tasks)
    .values({
      user_id: userId,
      name,
      is_baseline,
      cadence,
      // A daily task cannot hold a date — see updateTask.
      planned_date: cadence === 'day' ? null : planned,
      color,
      category,
      active: true,
    })
    .returning({ id: tasks.id })

  // A daily task is on today's list as surely as one placed there.
  if (cadence === 'day' || planned === now) await putOnTopOfToday(db, userId, now, made)
}

/** One paste of names creates at most this many tasks. */
const MAX_BULK = 100

/**
 * The capture sheet's *Many* mode: one task per line, created in a single write.
 *
 * Names only. Everything else defaults, which is exactly a backlog item — no
 * cadence, no date, not baseline — because cadence, category, baseline and
 * colour are per-task judgements and one answer applied to eight pasted lines
 * would be wrong more often than right. They are set afterwards, in the editor.
 *
 * NOT a loop over `create_task` on the client. That would be N round trips
 * against a machine that under scale-to-zero may have just woken, and a failure
 * at item seven would leave four created, three not, and nothing sensible to say
 * about it. This is one statement.
 *
 * This is also not `capture` coming back — v4 deleted that because `create_task`
 * with a name and nothing else already did the same thing. This does something
 * `create_task` cannot express at all.
 */
async function createTasks(
  db: DB,
  userId: number,
  now: ISODate,
  b: Record<string, unknown>,
): Promise<void> {
  onlyFields(b, ['names', 'planned_date'])
  const raw = b['names']
  if (!Array.isArray(raw) || raw.some((v) => typeof v !== 'string')) {
    throw new BadRequest('names must be an array of strings')
  }

  // Trim, drop the blanks, and collapse repeats WITHIN the batch: one paste that
  // lists a thing twice meant it once. Duplicates against tasks that already
  // exist are deliberately not checked — nothing else in the model treats a name
  // as unique, and adding that here would be a rule with one enforcement point.
  const names = [...new Set(raw.map((n) => (n as string).trim()).filter((n) => n !== ''))]

  // Creating nothing and reporting success is worse than saying so. This is the
  // same answer `create_task` gives an empty name.
  if (names.length === 0) throw new BadRequest('names must hold at least one name')
  if (names.length > MAX_BULK) throw new BadRequest(`names must hold at most ${MAX_BULK} names`)

  // One date for the whole batch: "these five things, today" is the gesture.
  const planned = 'planned_date' in b ? reqDateOrNull(b, 'planned_date') : null
  // Bulk capture makes one-offs, whose period never ends — so the far edge never
  // bites here and the near one still does.
  checkPlacement(now, null, planned)

  const made = await db
    .insert(tasks)
    .values(
      names.map((name) => ({
        user_id: userId,
        name,
        is_baseline: false,
        cadence: null,
        // Bulk capture makes one-offs, so there is no daily case to null out.
        planned_date: planned,
        color: null,
        category: null,
        active: true,
      })),
    )
    .returning({ id: tasks.id })

  if (planned === now) await putOnTopOfToday(db, userId, now, made)
}

/**
 * The capture sheet's *Marker* mode: a label for a point in today's list.
 *
 * Its own command rather than a flag on `create_task`, which would then have to
 * say which of its other five fields a marker may not carry. A marker has a name
 * and nothing else, so this takes a name and writes the rest: today, one-off,
 * not baseline. `is_marker` is never written anywhere else.
 */
async function createMarker(
  db: DB,
  userId: number,
  now: ISODate,
  b: Record<string, unknown>,
): Promise<void> {
  onlyFields(b, ['name'])
  const made = await db
    .insert(tasks)
    .values({
      user_id: userId,
      name: reqName(b, 'name'),
      is_marker: true,
      cadence: null,
      planned_date: now,
      active: true,
    })
    .returning({ id: tasks.id })
  await putOnTopOfToday(db, userId, now, made)
}

/**
 * Puts tasks just created onto the top of today's arrangement.
 *
 * Something you have just added to today is the thing you are about to do, and
 * without this it falls below everything arranged — `sortTasks` sinks what
 * `task_order` does not list. On a day nobody has arranged the rest stay
 * unlisted, so they keep their category-then-name order below it.
 *
 * Sorted by id because SQLite does not promise RETURNING rows in insertion
 * order, and autoincrement does: a pasted batch keeps the order it was typed in.
 *
 * Not in a transaction with the insert, which libSQL would need a separate
 * handle for (see `resetOverdue`). If this write fails the task still exists
 * and sits at the bottom of the list, which is where it would have gone before.
 */
async function putOnTopOfToday(
  db: DB,
  userId: number,
  now: ISODate,
  made: { id: number }[],
): Promise<void> {
  const ids = made.map((r) => r.id).sort((a, b) => a - b)
  const [day] = await db
    .select({ task_order: days.task_order })
    .from(days)
    .where(and(eq(days.user_id, userId), eq(days.date, now)))
  const order = parseTaskOrder(day?.task_order ?? null) ?? []
  await upsertDay(db, userId, now, { task_order: JSON.stringify([...ids, ...order]) })
}

async function updateTask(
  db: DB,
  userId: number,
  now: ISODate,
  b: Record<string, unknown>,
): Promise<void> {
  onlyFields(b, ['id', 'name', 'is_baseline', 'cadence', 'planned_date', 'color', 'category'])
  const task = await loadTask(db, userId, reqId(b, 'id'))
  // A marker's label is all it has. `is_marker` itself is never in the list
  // above, so nothing becomes a marker or stops being one.
  if (task.is_marker) onlyFields(b, ['id', 'name'])

  // 'key in body' throughout: an omitted field is untouched, an explicit null
  // clears. A truthiness check cannot tell those apart.
  const cadence = 'cadence' in b ? reqCadenceOrNull(b, 'cadence') : task.cadence

  const patch: Partial<TaskRow> = {}
  if ('name' in b) patch.name = reqName(b, 'name')
  if ('is_baseline' in b) patch.is_baseline = reqBoolean(b, 'is_baseline')
  if ('cadence' in b) patch.cadence = cadence
  if ('planned_date' in b) patch.planned_date = reqDateOrNull(b, 'planned_date')
  // Stored whatever the baseline flag says: the views null it out for a
  // non-baseline task, so unticking Baseline is not destructive and re-ticking
  // brings the colour back.
  if ('color' in b) patch.color = reqColorOrNull(b, 'color')
  if ('category' in b) patch.category = reqTextOrNull(b, 'category')

  // Against the cadence the task will have, not the one it had: a save can move
  // a task to a shorter period and a date in the same breath.
  if ('planned_date' in b) checkPlacement(now, cadence, patch.planned_date ?? null)

  if (Object.keys(patch).length === 0) return

  // A daily task is implicitly on every day and is never placed, so a date on
  // one is a value the model says cannot exist. Unconditional: writing null over
  // null is the same write, and asking whether it was already null is a branch
  // guarding a state that cannot occur.
  if (cadence === 'day') patch.planned_date = null
  /*
   * A period can shrink out from under a date that is not being touched.
   *
   * The editor always sends `cadence` and only sends `planned_date` when the day
   * chip was changed, so moving a one-off placed months out to Weekly arrives
   * here as a cadence and no date — and the row would keep a date its new period
   * can never reach, which is the un-overdue, un-unplaced, un-done state the
   * bound exists to prevent.
   *
   * Cleared rather than refused. The date stopped meaning anything when the
   * period shrank under it, exactly as a daily task's does above, and rejecting
   * a save nobody made a date change in would be a 409 pointing at a field the
   * person never touched.
   */
  // Never on a marker: its date is the day it belongs to, and once that day
  // has passed it fails the bound by design.
  if (
    !task.is_marker &&
    !('planned_date' in b) &&
    !placementFits(now, cadence, task.planned_date)
  ) {
    patch.planned_date = null
  }

  await db.update(tasks).set(patch).where(eq(tasks.id, task.id)).run()
}

/** The only removal in the system. There is no delete anywhere. */
async function archiveTask(db: DB, userId: number, b: Record<string, unknown>): Promise<void> {
  onlyFields(b, ['id'])
  const task = await loadTask(db, userId, reqId(b, 'id'))
  await db.update(tasks).set({ active: false }).where(eq(tasks.id, task.id)).run()
}

// ---------------------------------------------------------------------------
// Day record. All three upsert today's row, creating it if absent — which is
// what keeps `days` sparse without the client tracking whether one exists.
// ---------------------------------------------------------------------------

async function upsertDay(
  db: DB,
  userId: number,
  now: ISODate,
  patch: { mood?: string | null; log?: string | null; task_order?: string | null },
): Promise<void> {
  await db
    .insert(days)
    // The key is (user_id, date), so two people record their own mood on the
    // same date without colliding.
    .values({ user_id: userId, date: now, ...patch })
    .onConflictDoUpdate({ target: [days.user_id, days.date], set: patch })
    .run()
}

/**
 * Records the day's mood. The mood set itself is not editable through the API —
 * it is seeded on first run and changed in the database.
 */
async function setMood(
  db: DB,
  userId: number,
  now: ISODate,
  b: Record<string, unknown>,
): Promise<void> {
  onlyFields(b, ['slug'])
  if (!('slug' in b)) throw new BadRequest('slug is required')

  const raw = b['slug']
  if (raw !== null && typeof raw !== 'string') throw new BadRequest('slug must be a string or null')
  const slug = raw === null ? null : await loadMoodSlug(db, raw)

  await upsertDay(db, userId, now, { mood: slug })
}

async function setLog(
  db: DB,
  userId: number,
  now: ISODate,
  b: Record<string, unknown>,
): Promise<void> {
  onlyFields(b, ['text'])
  if (!('text' in b)) throw new BadRequest('text is required')

  const raw = b['text']
  if (raw !== null && typeof raw !== 'string') throw new BadRequest('text must be a string')
  // An empty entry is the absence of one.
  const text = raw === null || raw === '' ? null : raw

  await upsertDay(db, userId, now, { log: text })
}

async function setTaskOrder(
  db: DB,
  userId: number,
  now: ISODate,
  b: Record<string, unknown>,
): Promise<void> {
  onlyFields(b, ['task_ids'])
  const raw = b['task_ids']
  if (!Array.isArray(raw) || raw.some((v) => typeof v !== 'number' || !Number.isInteger(v))) {
    throw new BadRequest('task_ids must be an array of integers')
  }

  // Stored opaquely. The order is disposable, per-day and
  // tolerant of stale ids, so completeness and existence are deliberately unchecked.
  await upsertDay(db, userId, now, { task_order: JSON.stringify(raw) })
}

// ---------------------------------------------------------------------------
// Tracker
// ---------------------------------------------------------------------------

/**
 * Correcting the record: a day you forgot to tick, ticked after the fact.
 *
 * THE ONLY COMMAND THAT ACCEPTS A DATE, and the narrowness is the entire reason
 * it is acceptable. It is not `complete` with a parameter — it is a different
 * gesture, reached from the Tracker grid and nowhere else, and `complete` stays
 * incapable of naming a day. You reach for this when you forgot Tuesday, not
 * when you are doing the thing.
 *
 * DAILY TASKS ONLY. A daily task's period IS the day named — `periodKey(date,
 * 'day')` returns the date itself — so a dated completion says exactly one thing
 * and cannot retroactively satisfy a week, a month or a quarter. It is also
 * exactly what the grid shows. Widening this to other cadences is a much larger
 * question about the period model and is not being asked here.
 *
 * `now` bounds the date rather than supplying it, which is the whole difference
 * between this and every other command. The clock is still read once, upstream.
 *
 * It does not touch `days`. A mood and a log live there, keyed differently, and
 * nothing has asked to correct one.
 *
 * A named shape — `set_*` — because a grid cell is a value at a coordinate, like
 * `set_mood` and `set_log`, not an action like `complete`. One command with a
 * boolean also means the client never has to decide which verb a cell needs.
 */
async function setCompletion(
  db: DB,
  userId: number,
  now: ISODate,
  b: Record<string, unknown>,
): Promise<void> {
  onlyFields(b, ['task_id', 'date', 'done'])
  const id = reqId(b, 'task_id')
  const date = reqDate(b, 'date')
  const done = reqBoolean(b, 'done')
  const task = await loadTask(db, userId, id)

  if (task.cadence !== 'day') throw new Rejected('only a daily task has a day to correct')
  if (date > now) throw new Rejected('cannot record a day that has not happened')
  /*
   * Archived, in the half that matches each precedent.
   *
   * This command does the work of two, and the two disagree on purpose:
   * `complete` and `place` refuse an archived task because adding to one is
   * work on something retired, while `uncomplete` allows it because removing a
   * record is cleanup. So does this — refusing to fill a cell, allowing one to
   * be emptied.
   *
   * It is not only symmetry. The grid draws ACTIVE dailies, so a completion
   * written against an archived task lands on a column nothing renders: a row
   * that cannot be seen and, without the other half of this rule, could not be
   * removed either.
   */
  if (done && !task.active) throw new Rejected('that task is archived')

  if (done) {
    // The same (task_id, completed_on) key `complete` relies on: correcting a
    // cell that is already filled is a no-op, never an error.
    await db
      .insert(completions)
      .values({ task_id: task.id, completed_on: date })
      .onConflictDoNothing()
      .run()
    return
  }

  // THAT ONE ROW, never `completionForPeriod`'s. A daily task's period is the
  // day itself, so the two agree — but this command is about a coordinate in the
  // grid, and the row under the cell is the row it means.
  await db
    .delete(completions)
    .where(and(eq(completions.task_id, task.id), eq(completions.completed_on, date)))
    .run()
}
