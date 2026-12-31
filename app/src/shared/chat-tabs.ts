/**
 * Which tab stands for a chat, for whatever is meant for "the chat's browser": opened files and addresses, chat
 * links, a dev server's preview, the file's chip, the phone, an agent whose chat is not on screen. The first tab
 * (it has the chat's own id) while there is one, else the one in front.
 */
export function chatTab(tabs: { id: string; active?: boolean }[], basePaneId: string): string {
  const tab = tabs.find((t) => t.id === basePaneId) ?? tabs.find((t) => t.active) ?? tabs[0]
  return tab?.id ?? basePaneId
}

/** A tab of this chat: its first, or a later one ("<base>::t…"). */
export const isTabOf = (id: unknown, basePaneId: string): id is string =>
  typeof id === 'string' && (id === basePaneId || id.startsWith(`${basePaneId}::t`))
