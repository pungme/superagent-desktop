import { app } from 'electron'
import { join, resolve, sep } from 'node:path'
import { SHIP_CHECK_ID, shipAgentRefusal } from '../shared/ship-check'
import { getDb } from './store'
import { appRowByChat } from './user-apps-store'

/** The app of Ship check's own conversation; undefined for every other chat. Light: the hook asks for every tool. */
export function shipAppId(chatId: string | null | undefined): string | undefined {
  if (!chatId) return undefined
  try {
    const a = appRowByChat(getDb(), chatId)
    return a?.origin === 'ours' && a.catalogId === SHIP_CHECK_ID ? a.id : undefined
  } catch {
    return undefined
  }
}

/** The agent's own tools (its shell, its edits, other servers), from the hook of Claude and Antigravity, and from Codex when it asks (codex/session.ts). */
export function shipBeforeAgent(chatId: string | null | undefined, tool: string, input: unknown): string | null {
  const id = shipAppId(chatId)
  if (!id) return null
  const files = join(app.getPath('userData'), 'apps', id, 'files') + sep
  return shipAgentRefusal(tool, (input ?? {}) as Record<string, unknown>, (p) => !!p && resolve(files, p).startsWith(files))
}
