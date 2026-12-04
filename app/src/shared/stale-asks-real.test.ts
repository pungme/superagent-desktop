import { describe, it } from 'vitest'
import Database from 'better-sqlite3'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { askThread, type ThreadRow } from './ask-link'
import { foldStatusRows } from './agent-status'

/**
 * Opt-in replay on a CLONE of the real store (COVE_PERF_DATA): every open (not closed) chat of a
 * Conductor project whose last ask block is still open by `askThread`, with what came after it.
 * STALE_OUT writes the table as JSON.
 */
const DATA = process.env.COVE_PERF_DATA
describe.skipIf(!DATA)('open asks on the real store', () => {
  it('lists them', () => {
    const db = new Database(join(DATA!, 'cove.db'), { readonly: true, fileMustExist: true })
    const ws = db.prepare('SELECT id, name, conductorChatId FROM workspaces WHERE conductorChatId IS NOT NULL').all() as { id: string; name: string; conductorChatId: string }[]
    const out: unknown[] = []
    for (const w of ws) {
      const chats = db.prepare('SELECT id, title, ticketNumber, conductorState, conductorStateWhy FROM chats WHERE conductorParentId = ? AND conductorClosedAt IS NULL').all(w.conductorChatId) as { id: string; title: string; ticketNumber: number | null; conductorState: string | null; conductorStateWhy: string | null }[]
      for (const c of chats) {
        const raw = (db.prepare("SELECT chatId, seq, ts, kind, data FROM chat_events WHERE chatId = ? AND (kind IN ('assistant','user') OR (kind='tool' AND instr(data,'\"agentStatus\"')>0)) ORDER BY seq DESC LIMIT 120").all(c.id) as { chatId: string; seq: number; ts: number; kind: string; data: string }[]).reverse()
        const rows = foldStatusRows(raw)
        const thread: ThreadRow[] = []
        const kinds: string[] = []
        for (const r of rows) {
          if (r.kind !== 'user' && r.kind !== 'assistant') continue
          let d: { text?: string; source?: string }
          try { d = JSON.parse(r.data) } catch { continue }
          if (!d.text?.trim()) continue
          const notice = r.kind === 'user' && (d.source === 'superagent' || /^\s*\[Superagent\]/.test(d.text))
          thread.push({ kind: r.kind, text: d.text, at: r.ts, ...(notice ? { notice: true } : {}) })
          kinds.push(`${r.kind}${notice ? '(notice)' : ''}${/^\s*\[Conductor\]/.test(d.text) ? '(conductor)' : ''}`)
        }
        const asks = askThread(thread)
        const last = asks[asks.length - 1]
        if (!last || last.closed) continue
        const idx = thread.findIndex((t) => t.at === last.at && t.text === last.text)
        const after = thread.slice(idx + 1).map((t, i) => ({ kind: kinds[idx + 1 + i], at: new Date(t.at).toISOString(), text: t.text.slice(0, 160) }))
        out.push({ ws: w.name, ticket: c.ticketNumber, title: c.title, state: c.conductorState, why: c.conductorStateWhy, q: (last.spec.question ?? "").slice(0, 120), askedAt: new Date(last.at).toISOString(), afterCount: after.length, after: after.slice(0, 6) })
      }
    }
    writeFileSync(process.env.STALE_OUT ?? '/tmp/stale.json', JSON.stringify(out, null, 1))
    console.log('open asks:', out.length)
  })
})
