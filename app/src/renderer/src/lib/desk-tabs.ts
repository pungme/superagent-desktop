/**
 * The desk's four buttons (Files, Todo, Terminal, Browser) are tabs: one shows at a time.
 * "this should be like tabs where when i select it switch between them" (2026-12-21). Before,
 * each was its own switch and the desk drew whichever ranked highest, so a lit Browser could sit
 * behind an open Terminal and a click seemed to do nothing.
 *
 * Files is the tree plus the file it opened (the viewer): one tab.
 */
export type DeskTab = 'files' | 'board' | 'term' | 'browser'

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
