import { sqliteTable, text, integer, index, primaryKey } from 'drizzle-orm/sqlite-core'
import type { Cadence, ISODate } from '../shared/types.ts'

/**
 * Property names are snake_case, identical to the column names and to the wire
 * format. There is no mapping layer anywhere.
 *
 * Dates are TEXT 'YYYY-MM-DD', never timestamps.
 *
 * OWNERSHIP. `tasks` and `days` carry a user_id; `completions` does not, because
 * a completion belongs to whoever owns its task and a second copy of that fact
 * could disagree with the first. `moods` is global — it is a vocabulary, not
 * anybody's data.
 */

/**
 * A person. There is no signup: users are created with `bun run user:add`, which
 * is also the only way to set a password — an argon2 hash cannot be typed into a
 * SQL console.
 *
 * `active` rather than deletion, like everywhere else in this model. Deleting a
 * user would orphan every task, completion and journal entry they own; setting
 * active to false stops them logging in and leaves the record intact.
 */
export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  /** argon2id, from Bun.password. Never compared by hand. */
  password_hash: text('password_hash').notNull(),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  /**
   * IANA name. The user's day boundary, and therefore what `today()` means for
   * them — a day belongs to a person, not to the server and not to the device
   * they happen to be holding.
   */
  timezone: text('timezone').notNull().default('America/New_York'),
  /**
   * An unspent invitation. 32 random bytes as hex, NULL once claimed.
   *
   * The token IS the security: the claim form takes it instead of a username,
   * so there is nothing to guess and nothing to enumerate.
   */
  claim_token: text('claim_token'),
  /** Epoch ms — an instant, not a day, like the session cookie's expiry. */
  claim_expires: integer('claim_expires'),
})

export const tasks = sqliteTable('tasks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** Owner. Every query in every view builder filters on this. */
  user_id: integer('user_id')
    .notNull()
    .references(() => users.id),
  name: text('name').notNull(),
  is_baseline: integer('is_baseline', { mode: 'boolean' }).notNull().default(false),
  /**
   * A point in today's list — *2pm*, *after lunch* — rather than a thing to do.
   * Made by `create_marker` and nothing else, and never changed after: a marker
   * is a one-off placed on the day it was made, which it never leaves and is
   * never overdue from. Its name is its label.
   */
  is_marker: integer('is_marker', { mode: 'boolean' }).notNull().default(false),
  /** null = one-off. The load-bearing nullable in the whole model. */
  cadence: text('cadence', { enum: ['day', 'week', 'month', 'quarter', 'year'] }).$type<Cadence>(),
  planned_date: text('planned_date').$type<ISODate>(),
  /**
   * '#rrggbb'. Baseline tasks only — the views null it out for anything else,
   * so the stored value survives unticking Baseline and returns when it is
   * re-ticked. The one purely presentational field in the model.
   */
  color: text('color'),
  /**
   * Free text, matched exactly. Groups tasks inside the To do panel; the Day
   * list ignores it. Not a table: the editor suggests categories already in use,
   * which is the cheap half of one.
   */
  category: text('category'),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
}, (t) => [
  // Every read starts "this user's active tasks", so this is the shape of
  // essentially every query the app makes.
  index('tasks_user_id_idx').on(t.user_id),
])

export const completions = sqliteTable(
  'completions',
  {
    task_id: integer('task_id')
      .notNull()
      .references(() => tasks.id),
    completed_on: text('completed_on').$type<ISODate>().notNull(),
  },
  (t) => [
    // Natural key, no surrogate. Makes completion idempotent for free.
    primaryKey({ columns: [t.task_id, t.completed_on] }),
    // History reads by date range; the pk only covers task_id-first lookups.
    index('completions_completed_on_idx').on(t.completed_on),
  ],
)

/**
 * One row per user per day. The key is (user_id, date): a day is only ever a
 * day for somebody, and two people record their own mood on the same date.
 */
export const days = sqliteTable(
  'days',
  {
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id),
    date: text('date').$type<ISODate>().notNull(),
    /** FK -> moods.slug. At most one mood per day. */
    mood: text('mood').references(() => moods.slug),
    log: text('log'),
    /** JSON array of task ids, stored opaquely. Named task_order; `order` is reserved. */
    task_order: text('task_order'),
  },
  (t) => [primaryKey({ columns: [t.user_id, t.date] })],
)

export const moods = sqliteTable('moods', {
  slug: text('slug').primaryKey(),
  emoji: text('emoji').notNull(),
  label: text('label').notNull(),
  sort_order: integer('sort_order').notNull(),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
})

export type TaskRow = typeof tasks.$inferSelect
export type CompletionRow = typeof completions.$inferSelect
export type DayRow = typeof days.$inferSelect
export type MoodRow = typeof moods.$inferSelect
export type UserRow = typeof users.$inferSelect
