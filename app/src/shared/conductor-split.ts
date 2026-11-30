/** The Conductor view's two columns: the chat on the left, the agents on the right. */
export const CHAT_MIN = 320
export const AGENTS_MIN = 360
/**
 * A window too small for both minimums: the agents pane switches to the compact cards (its slim
 * mode, `agentsSlim`) and holds this floor; full cards were squeezed to 200px before, one word per
 * line (2026-11-30, "should have minimum width that it can go").
 */
export const AGENTS_FLOOR = 240

/** The full view's agents pane is narrower than its full cards need: show the compact cards. */
export function agentsSlim(px: number): boolean {
  return px > 0 && px < AGENTS_MIN - 0.5
}
export const KEY_STEP = 16
export const CHAT_WIDTH_KEY = 'cove.conductor.chatWidth'

/** The widest the chat may be inside a row `total` px wide: the agents keep their minimum. */
export function chatMax(total: number): number {
  return Math.max(CHAT_MIN, total - AGENTS_MIN)
}

/** A wanted chat width held to its minimum, to what leaves the agents theirs, and to whole px. */
export function clampChat(px: number, total: number): number {
  if (!Number.isFinite(px)) return CHAT_MIN
  return Math.round(Math.min(chatMax(total), Math.max(CHAT_MIN, px)))
}

/** What a saved value is worth: a sane number of px, or null for "use the default". */
export function readChatWidth(raw: string | null): number | null {
  if (raw === null || raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= CHAT_MIN && n < 10000 ? Math.round(n) : null
}

/**
 * The compact agents column, right of the Conductor chat while a page, To-dos or Files are open.
 * Dragged by its left edge, kept per Mac. Below COMPACT_MIN its cards drop to tile + title only
 * (`compactSlim`); never narrower than COMPACT_FLOOR, never wider than COMPACT_MAX or than what
 * leaves the chat and the view COMPACT_ROOM between them, so a narrow window slims it first.
 */
export const COMPACT_DEFAULT = 300
export const COMPACT_MIN = 260
/** The narrowest the column goes: below this a card's ask wrapped one word per line (2026-11-30). */
export const COMPACT_FLOOR = 240
export const COMPACT_MAX = 520
export const COMPACT_WIDTH_KEY = 'cove.conductor.compactWidth'
export const COMPACT_ROOM = 600

/** A wanted column width held between the floor and what the row `total` px wide can give. */
export function clampCompact(px: number, total = Infinity): number {
  if (!Number.isFinite(px)) return COMPACT_DEFAULT
  const max = Math.max(COMPACT_FLOOR, Math.min(COMPACT_MAX, total - COMPACT_ROOM))
  return Math.round(Math.min(max, Math.max(COMPACT_FLOOR, px)))
}

/** A saved column width, or the default for nothing or nonsense. */
export function readCompactWidth(raw: string | null): number {
  if (raw === null || raw === '') return COMPACT_DEFAULT
  const n = Number(raw)
  return Number.isFinite(n) && n >= COMPACT_FLOOR && n <= COMPACT_MAX
    ? Math.round(n)
    : COMPACT_DEFAULT
}

/** Too narrow for the summary line: tile and title only (never bare dots). */
export function compactSlim(px: number): boolean {
  return px < COMPACT_MIN
}
