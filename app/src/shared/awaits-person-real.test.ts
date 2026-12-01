import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { awaitsPerson, selfAnswer, type TailRow } from './awaits-person'

/**
 * Opt-in replay on a COPY of the real store (COVE_PERF_DATA = a data_copy folder; never the live
 * one): every message Superagent sent an agent by itself, judged by the gate as it would have been
 * at that moment, and every reply that picked its own option after one. AWAITS_OUT writes the table.
 */
const DATA = process.env.COVE_PERF_DATA

describe.skipIf(!DATA)('waiting on the person, replayed on the real store', () => {
  it('holds the nudges that reached an agent waiting on the person, and finds the self-answers', () => {
    const db = new Database(join(DATA!, 'cove.db'), { readonly: true, fileMustExist: true })
    const chats = db
      .prepare(
        "SELECT DISTINCT chatId FROM chat_events WHERE kind = 'user' AND (data LIKE '%\"source\":\"superagent\"%' OR data LIKE '%\"text\":\"[Conductor]%')"
      )
      .all() as { chatId: string }[]
    const mains = new Set(
      (db.prepare('SELECT conductorChatId AS id FROM workspaces WHERE conductorChatId IS NOT NULL').all() as {
        id: string
      }[]).map((r) => r.id)
    )
    const titles = new Map(
      (db.prepare('SELECT id, title, ticketNumber FROM chats').all() as {
        id: string
        title: string | null
        ticketNumber: number | null
      }[]).map((r) => [r.id, `${r.ticketNumber != null ? `#${r.ticketNumber} ` : ''}${r.title ?? ''}`])
    )
    let nudges = 0
    const held: { chat: string; at: string; why: string; text: string }[] = []
    const picked: { chat: string; at: string; label: string; reply: string }[] = []
    for (const { chatId } of chats) {
      if (mains.has(chatId)) continue
      const rows = db
        .prepare(
          "SELECT ts, kind, data FROM chat_events WHERE chatId = ? AND kind IN ('user', 'assistant') ORDER BY seq"
        )
        .all(chatId) as { ts: number; kind: string; data: string }[]
      const seen: TailRow[] = []
      for (const r of rows) {
        let d: TailRow
        try {
          d = JSON.parse(r.data) as TailRow
        } catch {
          continue
        }
        const row: TailRow = { kind: r.kind, text: d.text, source: d.source, system: d.system }
        // Older nudges carry no source: their [Conductor] / (Superagent: …) opening says it.
        const auto =
          d.source === 'superagent' || /^\s*(?:\[Conductor\]|\(Superagent: )/.test(d.text ?? '')
        if (r.kind === 'user' && auto) {
          nudges++
          const why = awaitsPerson({ rows: seen.slice(-40) })
          if (why)
            held.push({
              chat: titles.get(chatId) ?? chatId.slice(0, 8),
              at: new Date(r.ts).toISOString(),
              why,
              text: (d.text ?? '').slice(0, 90)
            })
        }
        if (r.kind === 'assistant' && d.text && !d.system) {
          const hit = selfAnswer(seen.slice(-40), d.text)
          if (hit)
            picked.push({
              chat: titles.get(chatId) ?? chatId.slice(0, 8),
              at: new Date(r.ts).toISOString(),
              label: hit.label,
              reply: d.text.slice(0, 90)
            })
        }
        seen.push(row)
      }
    }
    db.close()
    const out = process.env.AWAITS_OUT
    if (out) writeFileSync(out, JSON.stringify({ nudges, held, picked }, null, 1))
    console.log(`automatic messages to agents: ${nudges}; would be held now: ${held.length}; self-answers: ${picked.length}`)
    // Today's incident is in it.
    expect(picked.some((p) => p.label === 'Yes, switch to DHCP')).toBe(true)
    expect(held.some((h) => h.chat.includes('Screener remote fails on phone hotspot'))).toBe(true)
  })
})
