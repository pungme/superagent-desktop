import { useStore } from '../state'
import { shown } from './keyboard'

/** Opening the history and bookmarks panel, and which page it and ⌘D speak for. */
export type LibraryView = 'history' | 'bookmarks'
export const OPEN_BROWSER_LIBRARY = 'cove:browser-library'
/** To the star of one pane: bookmark the page it shows. The star answers with preventDefault. */
export const BOOKMARK_PANE = 'cove:bookmark-pane'
/** To the tabs a pane is one of: open an address beside it. Taken with preventDefault. */
export const OPEN_BESIDE = 'cove:open-beside-pane'

export function openBrowserLibrary(view: LibraryView, paneId: string | null = paneOnScreen()): void {
  window.dispatchEvent(new CustomEvent(OPEN_BROWSER_LIBRARY, { detail: { view, paneId } }))
}

/** The page on screen; with several (a split), the active chat's. */
export function paneOnScreen(): string | null {
  const ids = [...document.querySelectorAll<HTMLElement>('.browser-host[data-pane-id]')]
    .filter(shown)
    .map((el) => el.dataset.paneId!)
  const s = useStore.getState()
  const chat = s.activeWorkspaceId ? s.activeChatId[s.activeWorkspaceId] : undefined
  return ids.find((id) => !!chat && id.split('::')[1] === chat) ?? ids[0] ?? null
}

/** ⌘D. With no page to bookmark, the bookmarks open instead of nothing happening. */
export function bookmarkPage(paneId: string | null = paneOnScreen()): void {
  const e = new CustomEvent(BOOKMARK_PANE, { detail: { paneId }, cancelable: true })
  if (paneId) window.dispatchEvent(e)
  if (!e.defaultPrevented) openBrowserLibrary('bookmarks', paneId)
}

/** A saved address: in the page the panel was opened from, else in the project's browser. */
export function goTo(url: string, paneId: string | null, beside = false): void {
  if (paneId && paneOnScreen() !== null) {
    if (beside) {
      const e = new CustomEvent(OPEN_BESIDE, { detail: { paneId, url }, cancelable: true })
      window.dispatchEvent(e)
      if (e.defaultPrevented) return
    }
    window.cove.browserNavigate(paneId, url)
    return
  }
  const s = useStore.getState()
  if (s.activeWorkspaceId && !s.overlay) s.openUrl(s.activeWorkspaceId, url, true)
  else window.cove.linkOpenExternal(url)
}
