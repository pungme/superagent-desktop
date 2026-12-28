import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { appDataVerdict } from '../shared/user-app-guard'
import { appRowByChat, isReceivedChat, markReceivedChat } from './user-apps-store'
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
  let db: ReturnType<typeof getDb>
  try {
    db = getDb()
  } catch {
    return undefined // before the store is up no chat is running
  }
  if (typeof db?.prepare !== 'function') return undefined
  try {
    const own = appRowByChat(db, chatId)
    if (own?.origin === 'received') return 'app'
    return isReceivedChat(db, chatId) ? 'chat' : undefined
  } catch {
    return 'chat' // cannot tell: no tools
  }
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
