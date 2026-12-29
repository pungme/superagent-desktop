/**
 * The Conductor view's two columns: the chat on the left, the agents on the right.
 * The chat never goes under CHAT_MIN (review #236, 2026-12-01: at the 800px window it was squeezed
 * to ~230px and its message box read "M e s s a g e" one letter per line). Room runs out in this
 * order instead: the agents narrow to their compact cards (AGENTS_FLOOR), then the sidebar folds
 * away by itself (`roomFit`), and only then, in the layout with a page beside the chat, the
 * compact agents column steps aside.
 */
export const CHAT_MIN = 440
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
/** What the chat and the view beside it keep before the compact column gets any. */
export const COMPACT_ROOM = 760
/** The page, To-dos or file beside the chat in the compact layout never goes under this. */
export const VIEW_MIN = 320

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

/** Room the sidebar gives back has to beat the need by this much before it comes back (no flicker). */
export const ROOM_SLACK = 24

/** Width the Conductor's row needs: the full view (chat | agents), or a view beside the chat. */
export function roomNeed(
  layout: 'full' | 'compact' | 'open',
  padding = 0,
  chrome = OPEN_CHROME
): number {
  if (layout === 'open') return CHAT_MIN + openPaneMin(chrome) + padding
  return layout === 'full'
    ? CHAT_MIN + AGENTS_FLOOR + padding
    : CHAT_MIN + VIEW_MIN + COMPACT_FLOOR + padding
}

/**
 * An agent opened beside Main (the inspector) is a chat too: its own message box keeps CHAT_MIN,
 * plus what the inspector draws round it (`chrome`: the spine's gutter and the card's edges,
 * measured; OPEN_CHROME until it is). Review #245 (beta.89): at 1100px its box read "Messag / e /
 * Claude …". When even a folded sidebar leaves no room for both chats, Main's column steps aside
 * while the agent is open (`roomFit`'s hideAgents, read as "the other chat"), never squeezed.
 */
export const OPEN_CHROME = 72
export function openPaneMin(chrome = OPEN_CHROME): number {
  const c = Number.isFinite(chrome) ? Math.min(200, Math.max(24, chrome)) : OPEN_CHROME
  return CHAT_MIN + Math.round(c)
}

export type RoomFit = {
  /** Fold the sidebar away for now (not the person's own setting; it comes back with the room). */
  collapseSidebar: boolean
  /** Even without the sidebar there is no room: the agents column steps aside, never the chat. */
  hideAgents: boolean
  /** A tool is open and the row cannot hold it beside a readable chat: the tool goes above it. */
  stackTool?: boolean
}

/**
 * What a row `room` px wide (measured as if the sidebar were shown) does to hold `need`, with a
 * sidebar `sidebar` px wide that could fold. `folded`: the sidebar is folded by this rule now, so it
 * only comes back with ROOM_SLACK to spare. A sidebar the person hid themselves is passed as 0.
 */
export function roomFit(room: number, sidebar: number, need: number, folded: boolean): RoomFit {
  if (!(room > 0)) return { collapseSidebar: false, hideAgents: false }
  const short = room < need + (folded ? ROOM_SLACK : 0)
  const collapseSidebar = short && sidebar > 0
  const hideAgents = room + (collapseSidebar ? sidebar : 0) < need
  return { collapseSidebar, hideAgents }
}

/** The narrowest a tool goes beside the Conductor chat, and the bar between the two. */
export const TOOL_MIN = 240
const TOOL_DIVIDER = 6
/**
 * What a row `room` px wide does while a tool (Files, To-dos, Terminal, a page) is open: the tool
 * narrows to TOOL_MIN, then the compact agents step aside, then the tool goes above the chat.
 * Choosing a tool never folds the sidebar: that is the person's own choice (2026-12-29, "when
 * select folder there why the left sidebar collapsed?").
 */
export function toolRoomFit(room: number): RoomFit {
  if (!(room > 0)) return { collapseSidebar: false, hideAgents: false, stackTool: false }
  const both = CHAT_MIN + TOOL_MIN + TOOL_DIVIDER
  return { collapseSidebar: false, hideAgents: room < both + COMPACT_FLOOR, stackTool: room < both }
}
