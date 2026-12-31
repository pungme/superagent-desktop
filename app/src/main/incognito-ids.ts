/**
 * Which chats are incognito, for everything that writes something down, and the little that is kept of them
 * while they are open: in memory, never on disk.
 *
 * An id stays known after its chat is deleted, until the app quits: a page that closes, a window that saves its
 * tabs or an agent that ends can all still write a moment later, when the chat's row can no longer say what it
 * was. No Electron and no database here, so the logs and the store can both ask.
 */
const ids = new Set<string>()
const ended = new Set<string>()
/** What would be rows in the kv table: tabs, addresses, saved prompts, sent messages for the ↑ key. */
const settings = new Map<string, string>()
const onEnd: ((chatId: string) => void)[] = []

export function noteIncognito(chatId: string): void {
  if (chatId) ids.add(chatId)
}

/** True for an open incognito chat and for one deleted since the app started. */
export function isKnownIncognito(chatId: string): boolean {
  return ids.has(chatId)
}

/** Does a pane id, a key or a log line name an incognito chat? */
export function namesIncognito(text: string | null | undefined): boolean {
  if (!text) return false
  for (const id of ids) if (text.includes(id)) return true
  return false
}

/**
 * The browser profile of a page: an incognito chat's own, in memory only (a name without `persist:`), whatever
 * was asked for. It starts signed out, and nothing of it reaches the disk.
 */
export function profileFor(paneId: string, asked: string): string {
  for (const id of ids) if (paneId.includes(id)) return incognitoProfile(id)
  return asked
}
export const incognitoProfile = (chatId: string): string => `incognito-${chatId}`

export function incognitoIds(): string[] {
  return [...ids]
}

/** Told once when an incognito chat is deleted: whoever holds something of it lets go. */
export function onIncognitoEnd(fn: (chatId: string) => void): void {
  onEnd.push(fn)
}

export function endIncognito(chatId: string): void {
  ids.add(chatId)
  ended.add(chatId)
  for (const k of [...settings.keys()]) if (k.includes(chatId)) settings.delete(k)
  for (const fn of onEnd) {
    try {
      fn(chatId)
    } catch {
      // one that cannot let go does not keep the others
    }
  }
}

/** Keeps a setting whose key names an incognito chat here. False: it is not one, write it as always. */
export function keepSetting(key: string, value: string): boolean {
  if (!namesIncognito(key)) return false
  if (![...ended].some((id) => key.includes(id))) settings.set(key, value)
  return true
}
export const keptSetting = (key: string): string | undefined => settings.get(key)
export const dropSetting = (key: string): boolean => settings.delete(key)
export const keptSettings = (): Map<string, string> => settings

/** For tests. */
export function resetIncognito(): void {
  ids.clear()
  ended.clear()
  settings.clear()
}
