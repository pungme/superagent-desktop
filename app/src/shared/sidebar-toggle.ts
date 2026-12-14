/**
 * What the sidebar key (⌃⌘S / ⌘\, the View menu's Toggle Sidebar, the footer and titlebar
 * buttons) does, as one rule. Two things hide the sidebar: the person's own fold (`collapsed`,
 * remembered) and a narrow Conductor (`folded`: some desk has no room, so the sidebar is laid
 * over the content only on request, `peek`).
 *
 * Before 2026-12-14 the key flipped `collapsed` even while a Conductor folded the sidebar, so a
 * sidebar the person had hidden needed two presses to appear ("hide sidebar shortcut doesnt
 * work"): the first changed nothing visible.
 */
export interface SidebarState {
  /** The person's setting (localStorage `cove.sidebarCollapsed`). */
  collapsed: boolean
  /** The sidebar is laid over a narrow Conductor. */
  peek: boolean
}

export function toggleSidebarState(s: SidebarState, folded: boolean): SidebarState {
  if (!folded) return { collapsed: !s.collapsed, peek: false }
  // Hidden by the person and by the narrow Conductor: show it (over the content, now).
  if (s.collapsed) return { collapsed: false, peek: true }
  return { collapsed: false, peek: !s.peek }
}

/** Whether the sidebar is on screen, in any form. */
export function sidebarVisible(s: SidebarState, folded: boolean): boolean {
  return folded ? s.peek && !s.collapsed : !s.collapsed
}
