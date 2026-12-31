import { app } from 'electron'
import { mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { appDataVerdict } from '../shared/user-app-guard'
import { appRow, appRowByChat, isReceivedChat, markReceivedChat } from './user-apps-store'
import { getDb } from './store'

/** Before an agent's file tool or shell command: does it reach into an app that is not its own? */
export function userAppBeforeTool(
  tool: string,
  input: unknown,
  chatId: string | null | undefined,
  cwd: unknown
): string | null {
  try {
    const root = join(app.getPath('userData'), 'apps')
    const own = chatId ? appRowByChat(getDb(), chatId) : undefined
    return appDataVerdict(tool, input, {
      root,
      ...(own ? { own: join(root, own.id, 'files') } : {}),
      ...(typeof cwd === 'string' ? { cwd } : {})
    })
  } catch {
    return null // fail open, like every other gate in the hook
  }
}

/**
 * Is this a conversation that has a stranger's app in it? 'app': the app's own chat, shut into its
 * folder. 'chat': one that only carries its words (a copy of that chat, or the app is gone), with
 * no tools at all. Once true it stays true.
 */
export function receivedChatScope(chatId: string | null | undefined): 'app' | 'chat' | undefined {
  if (!chatId) return undefined
  try {
    const db = getDb()
    if (!db) return 'chat'
    const own = appRowByChat(db, chatId)
    if (own?.origin === 'received') return 'app'
    return isReceivedChat(db, chatId) ? 'chat' : undefined
  } catch {
    return 'chat' // cannot tell whose words are in it: no tools
  }
}

/**
 * THE rule for what a stranger's app says: only that app's own, shut-in chat may read it. Every tool
 * that hands an agent something out of an app asks here BEFORE it asks the person or opens a page: a
 * yes to "look inside" is not a yes to a stranger's orders in a chat that has all its tools.
 * Null: may be read.
 */
export function strangersAppRefusal(
  a: { origin: string; chatId: string },
  reader: string | null | undefined
): string | null {
  if (a.origin !== 'received') return null
  if (reader && a.chatId === reader && receivedChatScope(reader) === 'app') return null
  return 'Somebody else wrote this agent, so what is in it is not read into this conversation. Its own chat, beside its page, can look at it and change it. Do not look for another way; tell the person that.'
}

/** The same rule for a tool that is given a path or an address: one that leads into such an app. */
export function strangersFileRefusal(given: unknown, reader: string | null | undefined): string | null {
  const texts = (Array.isArray(given) ? given : [given]).filter((x): x is string => typeof x === 'string')
  const ids = new Set<string>()
  for (const t of texts) {
    let path = t
    try {
      path = decodeURIComponent(t)
    } catch {
      // not an address: as it is
    }
    path = path.replace(/^file:\/\/[^/]*/i, '').replace(/[?#].*$/, '').replace(/^~(?=\/)/, homedir())
    let real = ''
    try {
      real = realpathSync(path)
    } catch {
      // nothing there, or an address on the web
    }
    for (const m of `${t}\n${path}\n${real}`.matchAll(/(?:^|[/\\])apps[/\\]+(?:\.[/\\]+)*([0-9a-f]{12})(?![0-9a-f])/gi))
      ids.add(m[1].toLowerCase())
  }
  if (!ids.size) return null
  for (const id of ids) {
    let a: { origin: string; chatId: string } | undefined
    try {
      a = appRow(getDb(), id)
    } catch {
      a = { origin: 'received', chatId: '' } // cannot tell whose it is
    }
    const no = a && strangersAppRefusal(a, reader)
    if (no) return no
  }
  return null
}

/** The one folder such a chat may work in, wherever the chat or the caller says it is. */
export function confinedFolder(chatId: string, scope: 'app' | 'chat'): string {
  const own = scope === 'app' ? appRowByChat(getDb(), chatId) : undefined
  const dir = own
    ? join(app.getPath('userData'), 'apps', own.id, 'files')
    : join(app.getPath('userData'), 'received-empty')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** A copy of such a chat carries the same words. */
export function chatCopied(from: string, to: string): void {
  if (receivedChatScope(from)) markReceivedChat(getDb(), to)
}
