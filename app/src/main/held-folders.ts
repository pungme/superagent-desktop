import { realpathSync } from 'fs'
import { heldFolders, type HeldChat } from '../shared/held-folders'
import { listSessions } from './agent'
import { chatActive } from './agent-reclaim'
import { chatCwd, getDb } from './store'

/** The folders agents hold right now (shared/held-folders.ts), real paths too; null when nobody could say. */
export function heldNow(): string[] | null {
  try {
    const rows = getDb()
      .prepare("SELECT id, cwd, conductorState AS s, conductorClosedAt AS c FROM chats WHERE cwd LIKE '%/.worktrees/%'")
      .all() as { id: string; cwd: string; s: string | null; c: number | null }[]
    const chats: HeldChat[] = rows.map((r) => ({ cwd: r.cwd, closed: r.c != null, state: r.s, active: false }))
    for (const id of new Set(listSessions().flatMap((s) => (s.chatId ? [s.chatId] : [])))) {
      const cwd = chatCwd(id)
      if (cwd) chats.push({ cwd, closed: false, state: null, active: chatActive(id) })
    }
    return heldFolders(chats).flatMap((f) => {
      try {
        return [f, realpathSync(f)]
      } catch {
        return [f]
      }
    })
  } catch {
    return null
  }
}
