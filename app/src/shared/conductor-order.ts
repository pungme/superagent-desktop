/**
 * The order of the project Conductors (the sidebar's Conductor section, ⌥⌘↑/↓, ⌘1–9, the phone).
 * The person sets it by dragging a card or ⌃⌥⌘↑/↓; it is kept in kv `conductor.order` as a list of
 * project ids. Pure: no Electron, no store.
 */

export const ORDER_KEY = 'conductor.order'

/** A saved order read back: only strings, no repeats; anything else reads as no order. */
export function parseOrder(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw) as unknown
    if (!Array.isArray(v)) return []
    return [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0))]
  } catch {
    return []
  }
}

/**
 * `items` in the saved order: those the order names first, in its order; the rest (a project whose
 * Conductor started after the last reorder) after them, in the order they came.
 */
export function applyOrder<T>(
  items: readonly T[],
  order: readonly string[],
  id: (t: T) => string
): T[] {
  const rank = new Map(order.map((x, i) => [x, i]))
  return items
    .map((t, i) => ({ t, i, r: rank.get(id(t)) }))
    .sort((a, b) => {
      if (a.r != null && b.r != null) return a.r - b.r
      if (a.r != null) return -1
      if (b.r != null) return 1
      return a.i - b.i
    })
    .map((x) => x.t)
}

/** `ids` with `id` moved to position `to` (clamped). Unknown id: unchanged. */
export function moveTo(ids: readonly string[], id: string, to: number): string[] {
  const from = ids.indexOf(id)
  if (from < 0) return [...ids]
  const rest = ids.filter((x) => x !== id)
  const at = Math.max(0, Math.min(rest.length, Math.round(to)))
  return [...rest.slice(0, at), id, ...rest.slice(at)]
}

/** `ids` with `id` one place up (-1) or down (1); at an end it stays (no wrap: a move is a place). */
export function moveBy(ids: readonly string[], id: string, d: 1 | -1): string[] {
  const from = ids.indexOf(id)
  if (from < 0) return [...ids]
  return moveTo(ids, id, from + d)
}

/**
 * Where a dragged card lands: the index among the OTHER cards (0 = first) whose slot holds `y`,
 * given each other card's vertical middle in list order. Past a card's middle = after it.
 */
export function dropSlot(middles: readonly number[], y: number): number {
  let i = 0
  while (i < middles.length && y > middles[i]) i++
  return i
}

/** ⌘1–9's list: the Conductors in their order, then the projects without one, as the sidebar lists them. */
export function numberedTargets(
  conductors: readonly string[],
  projects: readonly string[]
): string[] {
  const has = new Set(conductors)
  return [...conductors, ...projects.filter((p) => !has.has(p))]
}
