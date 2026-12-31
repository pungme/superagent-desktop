import { isTabOf } from '../../../shared/chat-tabs'

export interface SavedTab {
  id: string
  initialUrl?: string
  /** Its page shut agents out (BrowserTabs): loaded again only when the person goes to it. */
  asks?: boolean
}
const KEY = 'browserTabs:'

/** A chat's saved tabs. The first one (the chat's own id) may be closed; another chat's ids are not its tabs. */
export function savedTabs(basePaneId: string): SavedTab[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY + basePaneId) ?? '[]')
    return Array.isArray(saved) ? (saved as SavedTab[]).filter((t) => isTabOf(t?.id, basePaneId)) : []
  } catch {
    return []
  }
}

export const saveTabs = (basePaneId: string, tabs: SavedTab[]): void =>
  localStorage.setItem(KEY + basePaneId, JSON.stringify(tabs))

/** Tells main, at the start, which chats have no first tab: their agents may work before they are shown. */
export function reportSavedTabs(): void {
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(KEY)) continue
    const base = key.slice(KEY.length)
    const ids = savedTabs(base).map((t) => t.id)
    if (ids.length && !ids.includes(base)) window.cove.browserTabsSaved(base, ids)
  }
}
