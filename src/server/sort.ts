import type { TaskRow } from './schema.ts'

/**
 * The one ordering function. Runs on the server; every task array in a view
 * model arrives already ordered and the client renders it as given.
 *
 *   is_done      -> a done task sinks, whatever else is true of it
 *   taskOrder    -> the manual arrangement, where one exists
 *   category     -> uncategorised last
 *   name
 *
 * Anything not listed in taskOrder falls below everything that is.
 *
 * Baseline is not on that list. Since v17 it is a mark on the row — its tint,
 * its weight and its colour — and not a position: the mark already separates
 * it, and a band that hoisted it past the arrangement meant a baseline task
 * could never be dragged below anything.
 *
 * Called ONCE PER LIST since v15. Day's done rows sit at the bottom of the same
 * array rather than in a second one sorted separately, and `days.task_order`
 * still spans both halves — which is what makes a task you tick and untick come
 * back to where you put it.
 *
 * `is_done` is not a column: every caller derives it from the completions, so
 * the constraint asks for it separately rather than through the Pick.
 *
 * Must not mutate the input.
 */
export function sortTasks<
  T extends Pick<TaskRow, 'id' | 'name' | 'category'> & { is_done: boolean },
>(tasks: T[], taskOrder: number[] | null): T[] {
  // Ids in taskOrder that match nothing shown today are simply never looked up
  // — the order is disposable and tolerant of stale ids.
  const position = new Map<number, number>()
  if (taskOrder) {
    for (const [i, id] of taskOrder.entries()) {
      if (!position.has(id)) position.set(id, i)
    }
  }

  return [...tasks].sort((a, b) => {
    if (a.is_done !== b.is_done) return a.is_done ? 1 : -1

    const pa = position.get(a.id)
    const pb = position.get(b.id)
    if (pa !== undefined && pb !== undefined) return pa - pb
    // Anything unlisted falls below everything listed.
    if (pa !== undefined) return -1
    if (pb !== undefined) return 1
    // The same category-then-name tail the Backlog and History sort by, rather
    // than a second copy of it.
    return byCategoryName(a, b)
  })
}

/**
 * Category (uncategorised last), then name.
 *
 * The tie-break shared by Day's list, the Backlog's groups and History's
 * columns. It is NOT `sortTasks` — there is no `days.task_order` here.
 *
 * One implementation because two screens show the same tasks in what should be
 * the same order: a column in the grid and a row in the backlog are the same
 * thing seen twice, and finding them ordered differently reads as a bug.
 */
export function byCategoryName(
  a: Pick<TaskRow, 'name' | 'category'>,
  b: Pick<TaskRow, 'name' | 'category'>,
): number {
  if (a.category !== b.category) {
    if (a.category === null) return 1
    if (b.category === null) return -1
    return a.category.localeCompare(b.category)
  }
  return a.name.localeCompare(b.name)
}
