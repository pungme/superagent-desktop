/**
 * The desk's four buttons (Files, Todo, Terminal, Browser) are tabs: one shows at a time.
 * "this should be like tabs where when i select it switch between them" (2026-12-21). Before,
 * each was its own switch and the desk drew whichever ranked highest, so a lit Browser could sit
 * behind an open Terminal and a click seemed to do nothing.
 *
 * Files is the tree plus the file it opened (the viewer): one tab.
 */
export type DeskTab = 'files' | 'board' | 'term' | 'browser'

/** The board's pane holds three views, each with its own icon in the strip. */
export type BoardView = 'todo' | 'contacts' | 'builds'

/**
 * The view to show for a saved one. `ships` is whether the project ships builds, undefined while
 * main has not answered yet: Builds stays until it is known that there are none. Anything else
 * saved (the Agents tab this pane once had) is Todo.
 */
export function boardViewOf(saved: string | null, ships: boolean | undefined): BoardView {
  if (saved === 'contacts') return 'contacts'
  return saved === 'builds' && ships !== false ? 'builds' : 'todo'
}

export type DeskTabsOpen = Record<DeskTab, boolean>

/** What the desk draws in front when several are open (state saved by an older build). */
const FRONT_ORDER: DeskTab[] = ['term', 'board', 'files', 'browser']

/** The tabs to close so that `keep` is the only one open. */
export function othersOpen(keep: DeskTab, open: DeskTabsOpen): DeskTab[] {
  return (Object.keys(open) as DeskTab[]).filter((t) => t !== keep && open[t])
}

/** Several open at once (an older build's saved state): the one the desk shows in front. */
export function frontTab(open: DeskTabsOpen): DeskTab | null {
  return FRONT_ORDER.find((t) => open[t]) ?? null
}

/**
 * After a change, which tab should be the only one open, or null when nothing needs closing.
 * `opened` is what just opened; `agentReveal` is true when the browser opened by itself because an
 * agent started browsing (not a click, a link, or an ask): it never takes the desk from a tab the
 * person has open, it closes instead (and stays closed for that turn).
 */
export function settleTabs(
  open: DeskTabsOpen,
  opened: DeskTab[],
  agentReveal: boolean
): { keep: DeskTab | null; close: DeskTab[] } {
  const several = (Object.keys(open) as DeskTab[]).filter((t) => open[t])
  if (several.length < 2) return { keep: several[0] ?? null, close: [] }
  const fresh = opened.filter((t) => open[t])
  if (fresh.length === 1 && fresh[0] === 'browser' && agentReveal) {
    return { keep: frontTab({ ...open, browser: false }), close: ['browser'] }
  }
  // The newest wins; with none (or several at once) the one the desk shows in front.
  const keep = fresh.length === 1 ? fresh[0] : frontTab(open)!
  return { keep, close: othersOpen(keep, open) }
}

/** Width of the tabs' strip down the left edge, border included (`.desk-tabs` in main.css). */
export const TAB_STRIP_W = 46

/**
 * The chat's share is of the row as it would be without the strip, so the strip's width comes out
 * of the pane and the chat stays as wide as it was. `strip` is 0 where there is none.
 */
export function chatBasis(share: number, strip: number): string {
  return strip ? `calc(${share * 100}% + ${share * strip}px)` : `${share * 100}%`
}

/** What `chatBasis` leaves the pane. */
export function paneBasis(share: number, strip: number): string {
  return strip ? `calc(${(1 - share) * 100}% - ${share * strip}px)` : `${(1 - share) * 100}%`
}

/** The bar between the pane and the chat (`.split-divider` in main.css). */
export const DIVIDER_W = 6

/** What a row `row` px wide has for the pane, the Conductor's chat and its agents column. */
export function columnsRoom(row: number, tree: number, strip: number): number {
  return row - tree - strip - DIVIDER_W
}

/** The share that makes the chat `chat` px wide in a row `row` px wide (the strip not counted in it). */
export function shareAt(chat: number, row: number, strip: number): number {
  return chat / (row + strip)
}
