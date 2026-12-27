import { externalBrowserForPane, browserName, type ExternalPage } from './external-browser'
import { browserBus, openPanes, type BrowserPaneState } from './browser'
import { basePaneOf } from './login-hold'
import { sealedPanes } from './sign-in-seal'
import type { WireBrowser } from '../shared/companion-protocol'

/**
 * The page an agent works on in the person's own browser (Brave, Chrome, Edge), as far as a phone may
 * see it. That browser also holds the person's own tabs, and the pane beside a chat can take one of
 * those (adoptTab), so a tab counts only once a tool of the agent's ran on it, and only on the site it
 * was working on: when the person takes the tab somewhere else, the phone sees nothing until the
 * agent acts there again.
 */

/** A page that moves this soon after the agent acted was moved by the agent (a link, a sign-in's redirects). */
const AGENT_MOVES_MS = 30_000

interface Seen {
  page: ExternalPage
  /** When a tool last ran on it. */
  at: number
  /** The site it was working on; null until its address is known. */
  site: string | null
  url: string
  title: string
}
/** By conversation (`ws::chat`): the tab its agent used last. */
const seen = new Map<string, Seen>()

export function siteOf(url: string): string {
  try {
    const u = new URL(url)
    return /^https?:$/.test(u.protocol) ? u.host : ''
  } catch {
    return ''
  }
}

const shown = (s: Seen): boolean => !s.page.session.closed && !!s.site && siteOf(s.url) === s.site

const state = (s: Seen, loading = false): BrowserPaneState => ({
  url: s.url,
  title: s.title,
  canGoBack: false,
  canGoForward: false,
  loading
})

/** Tell the phones how this conversation's page stands now (phonePage decides what they hear). */
function tell(base: string): void {
  const built = openPanes().find((p) => p.paneId === base)?.state ?? null
  browserBus.emit('state', { paneId: base, state: built })
}

/** Where the page is, asked of the page itself. */
async function look(s: Seen): Promise<void> {
  const [url, title] = (await s.page.executeJavaScript('[location.href, document.title]')) as [
    string,
    string
  ]
  s.url = String(url ?? '')
  s.title = String(title ?? '')
}

/** A tool of this conversation's agent is about to run on this tab (automation.ts). */
export function agentWorksOn(paneId: string, page: ExternalPage): void {
  const base = basePaneOf(paneId)
  let s = seen.get(base)
  if (s?.page !== page) {
    s = { page, at: 0, site: null, url: '', title: '' }
    seen.set(base, s)
    follow(base, s)
  }
  s.at = Date.now()
  const known = s
  const was = shown(s)
  void look(s)
    .then(() => {
      // The tool may have moved it meanwhile: where it is now is where the agent is.
      known.site = siteOf(known.url)
      if (seen.get(base) === known && shown(known) !== was) tell(base)
    })
    .catch(() => undefined)
}

function follow(base: string, s: Seen): void {
  s.page.session.onClosed(() => {
    if (seen.get(base) !== s) return
    seen.delete(base)
    tell(base)
  })
  s.page.session.on((method, params) => {
    if (seen.get(base) !== s) return
    if (method === 'Page.frameNavigated') {
      const frame = params.frame as { parentId?: string; url?: string }
      if (frame.parentId || !frame.url) return
      s.url = frame.url
      s.title = ''
      if (Date.now() - s.at < AGENT_MOVES_MS) s.site = siteOf(s.url)
      tell(base)
    } else if (method === 'Page.loadEventFired') {
      void look(s)
        .then(() => seen.get(base) === s && tell(base))
        .catch(() => undefined)
    }
  })
}

/** The page a phone may see for this conversation, or null. */
export function agentPage(base: string): Seen | null {
  const s = seen.get(base)
  if (!s || !shown(s) || externalBrowserForPane(base) !== s.page.browser) return null
  // Mid sign-in the fields hold a password.
  return sealedPanes.has(base) ? null : s
}

/** Conversations with such a page, for a phone that has just connected. */
export function openAgentPages(): string[] {
  return [...seen.keys()].filter((base) => agentPage(base))
}

/**
 * What a phone hears about a conversation's page. One that browses in the person's own browser is
 * described by its agent's tab there, never by the built-in pane behind it. `takes`: the phone knows
 * such pages (hello cap 'agent-page'); an older one would offer to tap and type into a page that
 * takes neither, so it hears of no page.
 */
export function phonePage(b: WireBrowser, workspaceId: string, takes: boolean): WireBrowser {
  const base = `${workspaceId}::${b.chatId}`
  const external = externalBrowserForPane(base)
  if (!external) return b
  const s = takes ? agentPage(base) : null
  const none = { url: '', title: '', canGoBack: false, canGoForward: false, loading: false }
  if (!s) return { chatId: b.chatId, open: false, ...none }
  return { chatId: b.chatId, open: true, ...state(s), app: browserName(external) }
}

/**
 * A picture of that page, or null when there is none to show. Looked at again after it was taken: a
 * page the person moved in the meantime is not sent.
 */
export async function agentPagePicture(
  base: string,
  take: (page: ExternalPage) => Promise<Buffer | undefined>
): Promise<{ jpeg: Buffer; url: string; title: string; app: string } | null> {
  const s = agentPage(base)
  if (!s) return null
  const jpeg = await take(s.page)
  await look(s)
  if (!jpeg || agentPage(base) !== s) return null
  return { jpeg, url: s.url, title: s.title, app: browserName(s.page.browser) }
}

/** Tests only. */
export function _resetAgentPages(): void {
  seen.clear()
}
