/**
 * How the browser pane gets out of the way of HTML drawn over it, and whose browsing it
 * announces (2026-12-19, "why when click this, the browser flashes and it show agent is
 * browsing"). The page is a native view above all HTML, so anything over it means taking the
 * view down and standing a still of the page in its place.
 */

/** What covers the page right now. */
export interface PaneCovers {
  /** A modal, palette or sheet anywhere in the window (the overlay lock). */
  overlay: boolean
  /** The person is in another app. */
  away: boolean
  /** Another window or panel sits over the pane. */
  occluded: boolean
  /** The in-place snip. */
  snipping: boolean
  /** The pane's own small menus: the browser picker, the address suggestions. */
  menu: boolean
  /** The new tab page with the person's own pages, drawn by the window (NewTabPage.tsx). */
  newTab?: boolean
}

/**
 * - `none`: the live page shows.
 * - `gentle`: only the pane's own small menu is over it. The still is put in place FIRST and
 *   the view taken down after, so the page never blinks out (the flash). The menu shows a
 *   frame or two later, which nobody notices on a dropdown.
 * - `hard`: a modal or the like must show at once: the view goes first and the still follows
 *   (a dialog sitting invisible under the page is worse than a blink).
 */
export function coverKind(c: PaneCovers): 'none' | 'gentle' | 'hard' {
  if (c.overlay || c.away || c.occluded || c.snipping || c.newTab) return 'hard'
  return c.menu ? 'gentle' : 'none'
}

/** The chat a pane id belongs to: `<workspace>::<chat>`, without a tab suffix (`::t…`). */
function paneScope(id: string): string {
  return id.split('::').slice(0, 2).join('::')
}

/**
 * Whether the agent's browsing (the pane id of its newest tool call) is THIS pane's. It used to
 * be matched by project, so an agent browsing in one chat lit the indicator in every browser pane
 * of the project.
 */
export function browsingHere(browsingPaneId: string | null, paneId: string): boolean {
  if (!browsingPaneId || browsingPaneId.endsWith('::routine')) return false
  return paneScope(browsingPaneId) === paneScope(paneId)
}
