/** The Conductor view's two columns: the chat on the left, the agents on the right. */
export const CHAT_MIN = 320
export const AGENTS_MIN = 360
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
