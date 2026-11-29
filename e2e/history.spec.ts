import { test, expect, addDays, dayList, type App } from './fixtures.ts'
import type { Locator, Page } from '@playwright/test'

/**
 * The History view — the grid. Dates down, active daily tasks across, filled
 * cells for completions, one mood column. Since v16 a task cell is a checkbox
 * that corrects the day it names; the log column is still read-only and there
 * is a test below that holds it to that.
 *
 * No date is ever hardcoded: every row expectation is derived from `app.today`
 * via `addDays`, and the grid's own claims are cross-checked against
 * `GET /api/history`.
 */

// ---------------------------------------------------------------------------
// Wire shapes (mirrors src/shared/types.ts — kept local so the spec never
// imports out of src/).
// ---------------------------------------------------------------------------

type MoodLite = { slug: string; emoji: string; label: string; active: boolean }
type HistoryLite = {
  columns: { task_id: number; name: string }[]
  rows: { date: string; mood: MoodLite | null; completed: number[] }[]
  next_before: string | null
}

// ---------------------------------------------------------------------------
// Date labelling oracle. Only Date.UTC() — never `new Date(iso)`.
// ---------------------------------------------------------------------------

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const MON = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

function parts(iso: string): { y: number; m: number; d: number } {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  return { y, m, d }
}

const DOW_LONG = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const
const MON_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

function dow(iso: string): number {
  const { y, m, d } = parts(iso)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

/** 'Sat 5 Sep' — the row header's own text, and its accessible name. */
function shortDate(iso: string): string {
  const { m, d } = parts(iso)
  return `${DOW[dow(iso)]} ${d} ${MON[m - 1]}`
}

/**
 * 'Saturday, 5 September' — the long form a cell's accessible name carries.
 *
 * Deliberately a second oracle rather than an import of `src/client/dates.ts`:
 * this suite asserts what a screen reader would be handed, and a spec that
 * imported the formatter would agree with the app by construction however wrong
 * both were.
 */
function longDate(iso: string): string {
  const { m, d } = parts(iso)
  return `${DOW_LONG[dow(iso)]}, ${d} ${MON_LONG[m - 1]}`
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

async function getHistory(app: App, query = 'limit=365'): Promise<HistoryLite> {
  const res = await app.fetch(`/api/history?${query}`)
  expect(res.ok).toBe(true)
  return (await res.json()) as HistoryLite
}

/** Total completions the grid could possibly be showing. */
async function completionCount(app: App): Promise<number> {
  const h = await getHistory(app)
  return h.rows.reduce((n, r) => n + r.completed.length, 0)
}

// ---------------------------------------------------------------------------
// Grid helpers — role-based throughout. The date column is a rowheader, so a
// data row is exactly "a row containing a rowheader"; the header row is not.
// ---------------------------------------------------------------------------

async function openHistory(page: Page, app: App): Promise<void> {
  await page.goto(app.url)
  await page.getByRole('navigation').getByRole('button', { name: 'Tracker', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Tracker' })).toBeVisible()
}

const dataRows = (page: Page): Locator =>
  page.getByRole('row').filter({ has: page.getByRole('rowheader') })

/** Row for `date`, addressed by the date its sticky header shows. */
function rowFor(page: Page, date: string): Locator {
  return dataRows(page).filter({
    has: page.getByRole('rowheader', { name: shortDate(date), exact: true }),
  })
}

/**
 * A row's cells from the MOOD column on: the mood cell, then one per task column.
 * '' is an empty cell, 'done' a filled one (the visually-hidden label), and an
 * emoji in the mood cell. Reading the whole row at once asserts the filled and
 * the unfilled cells in the same breath.
 *
 * The leading LOG cell is dropped. It holds a control rather than a value, and
 * it has its own tests further down; counting it here would put a meaningless
 * empty string in front of every expectation in this file. Its absence from
 * this helper is why every one of them said `['', 'done']` and got `['', '',
 * 'done']` from the moment v6 added the column — this suite has been red since,
 * and nothing else noticed.
 */
function cells(row: Locator): Promise<string[]> {
  return row
    .getByRole('cell')
    .evaluateAll((els) => els.slice(1).map((e) => (e.textContent ?? '').trim()))
}

/**
 * A cell's own control, addressed the way a screen reader or a voice command
 * would reach it: by the pair of coordinates in its name.
 *
 * Deliberately not by column index, which is what `cells()` above uses. An index
 * addresses the grid's LAYOUT, and the reason the name carries both coordinates
 * is that the layout is not available to everybody — so a test that reached for
 * the third `td` would be passing on evidence the name was never needed.
 */
function cellTick(page: Page, task: string, date: string): Locator {
  return page.getByRole('checkbox', { name: `${task}, ${longDate(date)}`, exact: true })
}

const scroller = (page: Page): Locator => page.getByRole('region', { name: 'Tracker grid' })

// ===========================================================================
// Columns
// ===========================================================================

test('columns are the active daily tasks only, in sort order', async ({ page, app }) => {
  const baseline = app.seed.task({ name: 'Zzz Baseline Daily', cadence: 'day', is_baseline: true })
  app.seed.task({ name: 'Beta Daily', cadence: 'day' })
  app.seed.task({ name: 'Alpha Daily', cadence: 'day' })
  app.seed.task({ name: 'Weekly Chore', cadence: 'week', planned_date: app.today })
  app.seed.task({ name: 'One Off Thing', cadence: null })
  app.seed.task({ name: 'Archived Daily', cadence: 'day', active: false })
  app.seed.completion(baseline, app.today)

  await openHistory(page, app)

  const headers = await page
    .getByRole('columnheader')
    .evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()))

  // Alphabetical, baseline included. Weekly, one-off and archived tasks are not
  // columns at all.
  expect(headers).toEqual([
    'Log',
    'Date',
    'Mood',
    'Alpha Daily',
    'Beta Daily',
    'Zzz Baseline Daily',
  ])

  const h = await getHistory(app)
  expect(h.columns.map((c) => c.name)).toEqual(['Alpha Daily', 'Beta Daily', 'Zzz Baseline Daily'])
})

// ===========================================================================
// Rows
// ===========================================================================

test('rows run most recent first and include days with nothing recorded', async ({ page, app }) => {
  const task = app.seed.task({ name: 'Take meds', cadence: 'day' })
  const old = addDays(app.today, -5)
  app.seed.completion(task, old)

  await openHistory(page, app)

  // today .. today-5 inclusive: six rows, five of them completely empty.
  await expect(dataRows(page)).toHaveCount(6)
  for (let i = 0; i < 6; i++) {
    await expect(dataRows(page).nth(i).getByRole('rowheader')).toHaveText(
      shortDate(addDays(app.today, -i)),
    )
  }

  // The gap is real and rendered: four empty rows between today and the record.
  for (let i = 0; i < 5; i++) {
    expect(await cells(dataRows(page).nth(i))).toEqual(['', ''])
  }
  expect(await cells(dataRows(page).nth(5))).toEqual(['', 'done'])

  const h = await getHistory(app)
  expect(h.rows.map((r) => r.date)).toEqual(
    Array.from({ length: 6 }, (_, i) => addDays(app.today, -i)),
  )
  expect(h.rows[5]!.date).toBe(old)
})

test('cells are filled exactly where a completion exists', async ({ page, app }) => {
  const a = app.seed.task({ name: 'Alpha Task', cadence: 'day' })
  const b = app.seed.task({ name: 'Bravo Task', cadence: 'day' })
  const back = addDays(app.today, -3)
  app.seed.completion(a, app.today)
  app.seed.completion(a, back)
  app.seed.completion(b, back)

  await openHistory(page, app)

  await expect(dataRows(page)).toHaveCount(4)
  // [mood, Alpha, Bravo]
  expect(await cells(rowFor(page, app.today))).toEqual(['', 'done', ''])
  expect(await cells(rowFor(page, addDays(app.today, -1)))).toEqual(['', '', ''])
  expect(await cells(rowFor(page, addDays(app.today, -2)))).toEqual(['', '', ''])
  expect(await cells(rowFor(page, back))).toEqual(['', 'done', 'done'])

  const h = await getHistory(app)
  expect(h.rows.find((r) => r.date === app.today)!.completed).toEqual([a])
  expect(h.rows.find((r) => r.date === back)!.completed).toEqual([a, b])
  expect(h.rows.find((r) => r.date === addDays(app.today, -1))!.completed).toEqual([])
})

// ===========================================================================
// Moods
// ===========================================================================

test("the mood column renders the day's emoji", async ({ page, app }) => {
  app.seed.task({ name: 'Take meds', cadence: 'day' })
  app.seed.day(app.today, { mood: 'happy' })
  app.seed.day(addDays(app.today, -2), { mood: 'angry' })

  await openHistory(page, app)

  await expect(dataRows(page)).toHaveCount(3)
  expect(await cells(rowFor(page, app.today))).toEqual(['😊', ''])
  expect(await cells(rowFor(page, addDays(app.today, -1)))).toEqual(['', ''])
  expect(await cells(rowFor(page, addDays(app.today, -2)))).toEqual(['🤬', ''])

  // The glyph is labelled, not decorative.
  await expect(rowFor(page, app.today).getByRole('img', { name: 'happy' })).toBeVisible()
  await expect(
    rowFor(page, addDays(app.today, -2)).getByRole('img', { name: 'angry' }),
  ).toBeVisible()

  const h = await getHistory(app)
  expect(h.rows.find((r) => r.date === app.today)!.mood?.slug).toBe('happy')
  expect(h.rows.find((r) => r.date === addDays(app.today, -1))!.mood).toBeNull()
})

test('a retired mood still renders in History', async ({ page, app }) => {
  app.seed.task({ name: 'Take meds', cadence: 'day' })
  app.seed.day(app.today, { mood: 'happy' })
  app.seed.retire('happy')

  // Retired really means retired: the Day view's picker row is what it has
  // dropped out of. (There is no /api/moods — the mood set is not editable
  // through the API at all.)
  const day = (await (await app.fetch('/api/day')).json()) as { moods: MoodLite[] }
  expect(day.moods.map((m) => m.slug)).not.toContain('happy')

  await openHistory(page, app)

  // ...and still resolved here. This is the one place it must still appear.
  expect(await cells(rowFor(page, app.today))).toEqual(['😊', ''])
  await expect(rowFor(page, app.today).getByRole('img', { name: 'happy' })).toBeVisible()

  const h = await getHistory(app)
  expect(h.rows[0]!.mood?.emoji).toBe('😊')
  expect(h.rows[0]!.mood?.active).toBe(false)
})

// ===========================================================================
// Correcting a day
//
// This block was "the grid is read-only: clicking cells changes nothing" until
// v16, which made the cells writable. That test could not be re-anchored — its
// premise was the thing being deleted — so it is inverted here: the same three
// gestures on the same seed, asserted positively.
// ===========================================================================

test('a cell corrects the day it names, and the record moves with it', async ({ page, app }) => {
  const task = app.seed.task({ name: 'Take meds', cadence: 'day' })
  app.seed.completion(task, app.today)
  app.seed.completion(task, addDays(app.today, -2))

  await openHistory(page, app)
  expect(await completionCount(app)).toBe(2)

  const filled = cellTick(page, 'Take meds', app.today)
  const empty = cellTick(page, 'Take meds', addDays(app.today, -1))
  await expect(filled).toHaveAttribute('aria-checked', 'true')
  await expect(empty).toHaveAttribute('aria-checked', 'false')

  // A day ticked by mistake, cleared.
  await filled.click()
  await expect(filled).toHaveAttribute('aria-checked', 'false')
  await expect.poll(() => completionCount(app)).toBe(1)

  // A day that was forgotten, filled in.
  await empty.click()
  await expect(empty).toHaveAttribute('aria-checked', 'true')
  await expect.poll(() => completionCount(app)).toBe(2)

  // Instantly reversible, which is what stands in for the confirm the cells
  // deliberately do not have. Two awaited clicks rather than a `dblclick()`:
  // two commands racing to the server would be a test of which reply landed
  // first, and reversibility is what the gesture is actually about.
  await empty.click()
  await expect(empty).toHaveAttribute('aria-checked', 'false')
  await expect.poll(() => completionCount(app)).toBe(1)

  // The rest of the column is untouched — the prediction is keyed by the cell,
  // not by the task, so correcting one day cannot light up another.
  expect(await cells(rowFor(page, addDays(app.today, -2)))).toEqual(['', 'done'])
  expect(await cells(rowFor(page, app.today))).toEqual(['', ''])

  // Nothing was refetched, so nothing was thrown away: the grid still holds the
  // rows it held before the correction.
  await expect(dataRows(page)).toHaveCount(3)

  const h = await getHistory(app)
  expect(h.rows.find((r) => r.date === addDays(app.today, -2))!.completed).toEqual([task])
  expect(h.rows.find((r) => r.date === app.today)!.completed).toEqual([])
})

test('a cell fills before the command lands, and reverts when it is refused', async ({
  page,
  app,
}) => {
  const task = app.seed.task({ name: 'Take meds', cadence: 'day' })
  app.seed.completion(task, addDays(app.today, -2))

  await openHistory(page, app)

  // Hold the command open. The cell has to fill on the CLICK rather than on the
  // reply: this app talks to a machine that may have just woken from
  // scale-to-zero, and a cell that waits reads as a click that missed.
  let release = (): void => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/commands/set_completion', async (route) => {
    await held
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Refused by the model.' }),
    })
  })

  const cell = cellTick(page, 'Take meds', app.today)
  await cell.click()

  // Predicted on screen...
  await expect(cell).toHaveAttribute('aria-checked', 'true')
  // ...and nothing written, because the command has not been answered yet.
  expect(await completionCount(app)).toBe(1)

  release()

  // Refused: the prediction is dropped and the reason is on screen. A 409 means
  // the write did not happen, so the grid is accurate again the moment it is.
  await expect(cell).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByRole('alert')).toContainText('Refused by the model.')
  expect(await completionCount(app)).toBe(1)
  expect(await cells(rowFor(page, app.today))).toEqual(['', ''])
})

test("a cell's accessible name carries both the task and the day", async ({ page, app }) => {
  const task = app.seed.task({ name: 'Take meds', cadence: 'day' })
  app.seed.task({ name: 'Walk Ringo', cadence: 'day' })
  app.seed.completion(task, addDays(app.today, -1))

  await openHistory(page, app)

  // Every cell in the grid is reachable by its pair. Named only for its task, a
  // checkbox would appear once per row in a screen reader's list with nothing to
  // tell the copies apart, and voice control would have no way to pick one.
  for (const date of [app.today, addDays(app.today, -1)]) {
    for (const name of ['Take meds', 'Walk Ringo']) {
      await expect(cellTick(page, name, date)).toHaveCount(1)
    }
  }

  // The exact shape, pinned: task, then the long date. The row header's short
  // form is for scanning a column; this one is read aloud.
  await expect(
    page.getByRole('checkbox', { name: `Take meds, ${longDate(app.today)}`, exact: true }),
  ).toHaveCount(1)
  await expect(
    page.getByRole('checkbox', { name: `Take meds, ${shortDate(app.today)}`, exact: true }),
  ).toHaveCount(0)
})

test('a day that has not happened has no cell to correct', async ({ page, app }) => {
  const task = app.seed.task({ name: 'Take meds', cadence: 'day' })
  app.seed.completion(task, app.today)

  await openHistory(page, app)

  // The grid never renders a row ahead of today, so there is no future cell to
  // refuse — the bound is the absence of the control rather than a disabled one.
  const tomorrow = addDays(app.today, 1)
  await expect(rowFor(page, tomorrow)).toHaveCount(0)
  await expect(cellTick(page, 'Take meds', tomorrow)).toHaveCount(0)

  // Today is the newest row there is, and its cell is the newest correctable one.
  await expect(dataRows(page).first().getByRole('rowheader')).toHaveText(shortDate(app.today))
  await expect(cellTick(page, 'Take meds', app.today)).toHaveCount(1)

  const h = await getHistory(app)
  expect(h.rows[0]!.date).toBe(app.today)
})

// ===========================================================================
// Overflow
// ===========================================================================

test('the grid scrolls sideways in its own box, never the page body', async ({ page, app }) => {
  /*
   * Enough columns to overflow the WIDEST project viewport, which is the
   * desktop one at 1280px. The Tracker is the one screen with no reading-width
   * cap, so that is the number to beat: 60 task columns at 26px is 1,560px of
   * cells before the log, date and mood columns are counted.
   *
   * It was 24 columns, seeded when a task column was 30px wide and the shell
   * was capped at 720px. Both of those are gone — v16 made the cells 26px
   * square — and 24 of them no longer overflow a desktop box, so the old seed
   * would have passed on a phone and proved nothing anywhere else.
   */
  let first = 0
  for (let i = 0; i < 60; i++) {
    const id = app.seed.task({ name: `Daily task ${String(i).padStart(2, '0')}`, cadence: 'day' })
    if (i === 0) first = id
  }
  app.seed.completion(first, app.today)

  await openHistory(page, app)
  await expect(page.getByRole('columnheader')).toHaveCount(63) // Log + Date + Mood + 60

  const box = await scroller(page).evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }))
  const body = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))

  // The grid's own container is the thing that scrolls...
  expect(box.scrollWidth).toBeGreaterThan(box.clientWidth)
  // ...and the page body never does.
  expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth)
})

// ===========================================================================
// Paging
// ===========================================================================

test('load earlier appends older rows, then reports the beginning of the record', async ({
  page,
  app,
}) => {
  const task = app.seed.task({ name: 'Take meds', cadence: 'day' })
  for (const n of [0, -30, -70, -100]) app.seed.completion(task, addDays(app.today, n))

  await openHistory(page, app)

  // First page: 60 rows, today back to today-59.
  await expect(dataRows(page)).toHaveCount(60)
  await expect(dataRows(page).nth(59).getByRole('rowheader')).toHaveText(
    shortDate(addDays(app.today, -59)),
  )
  await expect(page.getByText('Beginning of the record.')).toHaveCount(0)

  const more = page.getByRole('button', { name: 'Load earlier' })
  await expect(more).toBeVisible()
  await more.click()

  // Older rows appended, down to the earliest thing recorded (today-100).
  await expect(dataRows(page)).toHaveCount(101)
  await expect(dataRows(page).nth(100).getByRole('rowheader')).toHaveText(
    shortDate(addDays(app.today, -100)),
  )
  expect(await cells(rowFor(page, addDays(app.today, -70)))).toEqual(['', 'done'])
  expect(await cells(rowFor(page, addDays(app.today, -100)))).toEqual(['', 'done'])
  expect(await cells(rowFor(page, addDays(app.today, -99)))).toEqual(['', ''])

  // Exhausted: the affordance is replaced, not merely disabled.
  await expect(page.getByRole('button', { name: 'Load earlier' })).toHaveCount(0)
  await expect(page.getByText('Beginning of the record.')).toBeVisible()

  const h = await getHistory(app, `limit=60&before=${addDays(app.today, -59)}`)
  expect(h.next_before).toBeNull()
  expect(h.rows[h.rows.length - 1]!.date).toBe(addDays(app.today, -100))
})

test('an empty database shows nothing recorded rather than an empty grid', async ({
  page,
  app,
}) => {
  await openHistory(page, app)

  await expect(page.getByText('Nothing recorded yet.')).toBeVisible()
  await expect(dataRows(page)).toHaveCount(0)

  const h = await getHistory(app)
  expect(h.rows).toEqual([])
  expect(h.next_before).toBeNull()
})

/**
 * The Log column. A journal entry is prose and will not fit a grid cell, so the
 * column says only whether there is one and opens it on demand.
 */
test('a day with a log offers a control that opens it; a day without offers none', async ({
  page,
  app,
}) => {
  app.seed.task({ name: 'MED', cadence: 'day' })
  app.seed.day(app.today, { log: 'Long day.\nThe gate is finally fixed.' })
  app.seed.day(addDays(app.today, -1), { mood: 'balanced' }) // a day, but no log

  await page.goto(app.url)
  await page.getByRole('button', { name: /^tracker$/i }).click()

  const opener = page.getByRole('button', { name: new RegExp(`^Read the log for`) })
  await expect(opener).toHaveCount(1) // only the day that has one

  await opener.click()
  const sheet = page.getByRole('dialog')
  await expect(sheet).toBeVisible()

  // The entry's own line breaks survive: it was typed as prose.
  const body = sheet.locator('.hist-read__log')
  await expect(body).toContainText('The gate is finally fixed.')
  expect(await body.innerText()).toContain('\n')

  await sheet.getByRole('button', { name: /^close$/i }).click()
  await expect(sheet).toHaveCount(0)
})

test('the grid stays read-only: opening a log changes nothing', async ({ page, app }) => {
  const id = app.seed.task({ name: 'MED', cadence: 'day' })
  app.seed.completion(id, app.today)
  app.seed.day(app.today, { log: 'noted' })

  const before = await (await app.fetch('/api/history')).json()

  await page.goto(app.url)
  await page.getByRole('button', { name: /^tracker$/i }).click()
  await page.getByRole('button', { name: /^Read the log for/ }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^close$/i })
    .click()

  const after = await (await app.fetch('/api/history')).json()
  expect(after).toEqual(before)
})

test('columns are ordered by category, then name — baseline lifts nothing', async ({
  page,
  app,
}) => {
  const post = (name: string, extra: Record<string, unknown>) =>
    app.fetch('/api/commands/create_task', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, cadence: 'day', ...extra }),
    })
  // Alphabetically Aardvark < Brush < Dishes < Zzz; by the real rule Dog leads,
  // then House, then Zebra — the baseline flag does not lift it — then none.
  await post('Zzz vital', { is_baseline: true, category: 'Zebra' })
  await post('Aardvark chore', { category: 'House' })
  await post('Brush Ringo', { category: 'Dog' })
  await post('Dishes', {})

  await page.goto(app.url)
  await page.getByRole('button', { name: /^tracker$/i }).click()

  // Polled: read once, the headings can be read before the grid has drawn.
  await expect
    .poll(async () => (await page.locator('.hist-h--task').allInnerTexts()).map((h) => h.trim()))
    .toEqual(['Brush Ringo', 'Aardvark chore', 'Zzz vital', 'Dishes'])
})

/**
 * A filled cell takes the task's colour where the column has one, so a
 * completion reads the same here as it does in the Day list and the panel.
 */
test("a filled cell wears the baseline task's colour, and a plain one does not", async ({
  page,
  app,
}) => {
  const post = (name: string, extra: Record<string, unknown>) =>
    app.fetch('/api/commands/create_task', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, cadence: 'day', ...extra }),
    })
  await post('MED', { is_baseline: true, color: '#c2410c' })
  await post('Zebra', {})

  // Tick both from the Day list so the completions are real.
  await page.goto(app.url)
  for (const name of ['MED', 'Zebra']) {
    await dayList(page)
      .getByRole('checkbox', { name: `Complete ${name}` })
      .click()
    await expect(dayList(page).getByRole('checkbox', { name: `Untick ${name}` })).toBeVisible()
  }

  await page.getByRole('button', { name: /^tracker$/i }).click()
  const cells = page.locator('.hist-cell--on')
  await expect(cells).toHaveCount(2)

  const painted = await cells.evaluateAll((els) =>
    els.map((el) => getComputedStyle(el).backgroundImage),
  )
  // Column order puts the baseline task first.
  expect(painted[0]).toContain('rgb(194, 65, 12)')
  expect(painted[1]).not.toContain('rgb(194, 65, 12)')
})
