/**
 * Which chats are incognito, for everything that writes something down, and the little that is kept of them
 * while they are open: in memory, never on disk.
 *
 * An id stays known after its chat is deleted, until the app quits: a page that closes, a window that saves its
 * tabs or an agent that ends can all still write a moment later, when the chat's row can no longer say what it
 * was. No Electron and no database here, so the logs and the store can both ask.
 */
const ids = new Set<string>()
/** The agents' sessions of these chats: a hook names its session, also after the chat is gone. */
const sessions = new Set<string>()
const ended = new Set<string>()
/** What would be rows in the kv table: tabs, addresses, saved prompts, sent messages for the ↑ key. */
const settings = new Map<string, string>()
const onEnd: ((chatId: string) => void)[] = []

/**
 * Tables with rows about one chat (`chatId`) that go with an incognito one. Not here, on purpose: what was made
 * for the project (a todo, a calendar date, a routine, an app).
 */
export const INCOGNITO_ROWS = [
  'chat_events',
  'drafts',
  'queued_sends',
  'session_edits',
  'session_field_sets',
  'conductor_beats',
  'received_chats'
]

export function noteIncognito(chatId: string): void {
  if (chatId) ids.add(chatId)
}

/** True for an open incognito chat and for one deleted since the app started. */
export function isKnownIncognito(chatId: string): boolean {
  return ids.has(chatId)
}

/**
 * Run on a row's words before the row is deleted: the same number of bytes, so SQLite writes over them in place.
 * A delete alone moves rows not yet deleted to other pages, and leaves their old text there, `secure_delete` or not.
 */
export const blanked = (column: string): string =>
  `${column} = printf('%.*c', length(CAST(${column} AS BLOB)), ' ')`

export function noteIncognitoSessionId(sessionId: string): void {
  if (sessionId) sessions.add(sessionId)
}
/** A session (or a chat id given as one) of an incognito chat. */
export function isIncognitoSession(sessionId: string | undefined): boolean {
  return !!sessionId && (sessions.has(sessionId) || ids.has(sessionId))
}

/** The chat's name as other chats, notifications and logs may say it. */
export function nameForOthers(chatId: string, title: string | null | undefined): string | null {
  return ids.has(chatId) ? 'An incognito chat' : title || null
}

/** A chat's row for text another chat's agent reads (and a card its chat keeps): with that name. */
export function chatForOthers<T extends { id: string; title: string | null }>(chat: T | undefined): T | undefined {
  return chat && ids.has(chat.id) ? { ...chat, title: nameForOthers(chat.id, chat.title) } : chat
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

/**
 * For a record or a log line that lists chats by id: an incognito one is written as 'incognito', which no chat is
 * called, so a restart reads it as a chat that is gone. `short`: also the start of an id, as log lines name a chat.
 */
export function hideIncognito(text: string, short = false): string {
  for (const id of ids) {
    text = text.replaceAll(id, 'incognito')
    if (short) text = text.replaceAll(id.slice(0, 8), 'incognito')
  }
  return text
}

/** Does a pane id (or a chat id) name an incognito chat that was deleted? Its agent may still be ending. */
export function namesEndedIncognito(text: string | null | undefined): boolean {
  if (!text) return false
  for (const id of ended) if (text.includes(id)) return true
  return false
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
  sessions.clear()
  ended.clear()
  settings.clear()
}
