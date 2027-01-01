import { cancelHttpAuth } from './browser-http-auth'
import { authHeld, publicAddress } from './http-auth-guard'
import { ipcMain } from 'electron'
import { chatTab, isTabOf } from '../shared/chat-tabs'
import { onIncognitoEnd } from './incognito-ids'

/**
 * A chat's browser tabs, as the main process knows them.
 *
 * Same idea as desktop.ts's snapshot: the tabs themselves are React state in
 * the renderer (BrowserTabs.tsx), one WebContentsView per tab. This is a
 * mirror the renderer keeps current, so the browser_* MCP tools — which run
 * out here, not in a window — know which tab is in front and can ask for a
 * new one, a switch or a close without owning any of that state themselves.
 *
 * Keyed by the chat's own base pane id ("<workspace>::<chat>", or the bare
 * workspace id pre-first-chat) — never by a tab's own id, which is that base
 * id for the first tab and "<base>::t<n>" for every one after it.
 */

export interface ChatTabInfo {
  id: string
  url: string
  title: string
  active: boolean
}

const tabsByChat = new Map<string, ChatTabInfo[]>()
/** The tabs a chat had when it was last on screen: it still has them while its strip is not up. */
const lastTabs = new Map<string, { id: string; active?: boolean }[]>()
const knownTabs = (basePaneId: string): { id: string; active?: boolean }[] =>
  tabsByChat.get(basePaneId) ?? lastTabs.get(basePaneId) ?? []

/** The tab that stands for the chat (shared/chat-tabs.ts), on screen or not. */
export function standingTab(basePaneId: string): string {
  return chatTab(knownTabs(basePaneId), basePaneId)
}

export function chatTabs(basePaneId: string): ChatTabInfo[] {
  return tabsByChat.get(basePaneId) ?? []
}

/**
 * The pane id of the tab in front for this chat — what browser_* tools drive.
 * Falls back to the base pane itself: before a BrowserTabs ever reports (or
 * once it unmounts), a chat has exactly the one tab it always had.
 */
export function activeChatTab(basePaneId: string): string {
  return tabsByChat.get(basePaneId)?.find((t) => t.active)?.id ?? basePaneId
}

/**
 * The tab the AGENT is working in, which is not necessarily the one in front.
 *
 * The tools used to drive whichever tab was in front. So the moment you opened
 * a tab of your own to look something up, the agent's next navigate took it
 * over and your page was gone. The agent now keeps the tab it started in until
 * it opens or switches tabs itself, or that tab is closed.
 */
const agentTabByChat = new Map<string, string>()

export function agentChatTab(basePaneId: string): string {
  const tabs = knownTabs(basePaneId)
  const pinned = agentTabByChat.get(basePaneId)
  if (pinned && tabs.some((t) => t.id === pinned)) return pinned
  // First use, or its tab was closed: take the one in front, and keep it. Off screen none is in front.
  const id = tabsByChat.has(basePaneId) ? activeChatTab(basePaneId) : standingTab(basePaneId)
  if (tabs.length) agentTabByChat.set(basePaneId, id)
  return id
}

/**
 * The number the agent knows each tab by. It stays with the tab: the person drags tabs
 * about while an agent works, and a position would then name a different page.
 */
const numbersByChat = new Map<string, Map<string, number>>()

export function tabNumber(basePaneId: string, tabId: string): number {
  let numbers = numbersByChat.get(basePaneId)
  if (!numbers) numbersByChat.set(basePaneId, (numbers = new Map()))
  let n = numbers.get(tabId)
  // Never reused, so a closed tab's number cannot come to mean another one.
  if (n === undefined) numbers.set(tabId, (n = numbers.size))
  return n
}

export function tabByNumber(basePaneId: string, n: number): ChatTabInfo | undefined {
  return chatTabs(basePaneId).find((t) => tabNumber(basePaneId, t.id) === n)
}

/** The agent opened or switched to this tab: its tools act here from now on. */
export function setAgentChatTab(basePaneId: string, tabId: string): void {
  agentTabByChat.set(basePaneId, tabId)
}

// Its addresses and titles are not kept in memory either, once an incognito chat is gone.
onIncognitoEnd((chatId) => {
  for (const all of [tabsByChat, lastTabs, agentTabByChat, numbersByChat])
    for (const id of all.keys()) if (id.includes(chatId)) all.delete(id)
})

export function registerChatBrowserTabsIpc(): void {
  ipcMain.on('browser:tabs-report', (_e, basePaneId: string, tabs: ChatTabInfo[]) => {
    for (const old of tabsByChat.get(basePaneId) ?? [])
      if (!tabs.some(t => t.id === old.id)) cancelHttpAuth(old.id)
    // Numbered as they arrive, so the first numbers follow the order on screen.
    for (const t of tabs) tabNumber(basePaneId, t.id)
    // A tab names its address before its page is there.
    tabs = tabs.map((t) => {
      const url = publicAddress(basePaneId, t.url)
      return url === t.url ? t : { ...t, url, title: url }
    })
    if (tabs.length) {
      tabsByChat.set(basePaneId, tabs)
      lastTabs.set(basePaneId, tabs)
    } else tabsByChat.delete(basePaneId)
  })
  // The saved tabs of a chat this run has not shown yet.
  ipcMain.on('browser:tabs-saved', (_e, basePaneId: unknown, ids: unknown) => {
    if (typeof basePaneId !== 'string' || !Array.isArray(ids) || lastTabs.has(basePaneId)) return
    const mine = ids.filter((id) => isTabOf(id, basePaneId))
    if (mine.length) lastTabs.set(basePaneId, mine.map((id) => ({ id })))
  })
}

/** The page the built-in pane shows for a chat (the agent's tab, else the one in front), if any. */
export function paneOpenPage(basePaneId: string): { url: string; title: string } | undefined {
  // Told to the agent with its message: nothing of a page it is shut out of.
  if (authHeld(basePaneId)) return undefined
  const tabs = chatTabs(basePaneId)
  const tab = tabs.find((t) => t.id === agentChatTab(basePaneId)) ?? tabs.find((t) => t.active)
  const url = tab?.url ?? ''
  return url && url !== 'about:blank' ? { url, title: tab?.title ?? '' } : undefined
}
