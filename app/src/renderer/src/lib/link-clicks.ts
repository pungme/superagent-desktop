import { cmdKey } from './platform'
import { useStore } from '../state'
import { namesIncognito } from './incognito-storage'
import { LINK_TARGET_KEY, isWebLink, linkAction, linkTargetOf } from '../../../shared/link-open'

/**
 * Links the person clicks anywhere in the window: chats, agents' reports, the
 * Conductor's chat and cards, ask cards, the board, a file viewer. A web link
 * opens in the Superagent browser pane of the chat it was clicked in
 * (shared/link-open.ts has the rule); ⌘-click or the link's right-click
 * "Open in Default Browser" (main's appContextTemplate) goes to the Mac's
 * browser. mailto:, file: and deep links are left to the window's own handling.
 *
 * One listener in the capture phase, so every `<a target="_blank">` the app
 * renders follows the rule without each component knowing about it.
 */

/** The chat desk a link sits in: which project's pane, and which chat's. */
function deskOf(el: Element): { workspaceId: string; deskId?: string } | null {
  const desk = el.closest<HTMLElement>('[data-link-ws]')
  const workspaceId = desk?.dataset.linkWs
  if (!desk || !workspaceId) return null
  // An agent opened inside the Conductor shows no pane of its own: its links
  // open beside the Conductor, in the project's pane on screen.
  if (desk.classList.contains('docked')) return { workspaceId }
  const chat = desk.dataset.desk
  return { workspaceId, deskId: chat && chat !== workspaceId ? chat : undefined }
}

function openInPane(url: string, at: { workspaceId: string; deskId?: string } | null): void {
  if (!at) {
    window.cove.linkOpenExternal(url)
    return
  }
  useStore.getState().openUrl(at.workspaceId, url, true, at.deskId)
}

/** The desk last right-clicked on a link, for the menu's "Open in Superagent Browser". */
let menuDesk: { workspaceId: string; deskId?: string } | null = null

export function installLinkClicks(): () => void {
  const onClick = (e: MouseEvent): void => {
    if (e.defaultPrevented || e.button !== 0) return
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!a) return
    const href = a.getAttribute('href')
    const at = deskOf(a)
    const action = linkAction({
      href,
      meta: cmdKey(e),
      // The Mac's browser would keep what an incognito chat opens; ⌘-click still goes there.
      target: at?.deskId && namesIncognito(at.deskId) ? 'pane' : linkTargetOf(localStorage.getItem(LINK_TARGET_KEY)),
      hasPane: !!at
    })
    if (action === 'default' || !href) return
    e.preventDefault()
    e.stopPropagation()
    if (action === 'system') window.cove.linkOpenExternal(href)
    else openInPane(href, at)
  }
  const onMenu = (e: MouseEvent): void => {
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    menuDesk = a && isWebLink(a.getAttribute('href')) ? deskOf(a) : null
  }
  document.addEventListener('click', onClick, true)
  document.addEventListener('contextmenu', onMenu, true)
  const off = window.cove.onLinkOpenPane?.((url) => openInPane(url, menuDesk))
  return () => {
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('contextmenu', onMenu, true)
    off?.()
  }
}
