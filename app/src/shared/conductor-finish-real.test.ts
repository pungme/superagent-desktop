import { describe, expect, it } from 'vitest'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { finishKind } from './conductor-finish'

/**
 * Opt-in replay on a COPY of the person's real store (COVE_PERF_DATA = a folder holding cove.db):
 * every turn end of every Conductor agent, judged by finishKind. Writes FINISH_REPORT (a JSON file)
 * when set, for reading the samples by eye. Skipped without the copy.
 */
const DATA = process.env.COVE_PERF_DATA
const db = DATA && existsSync(join(DATA, 'cove.db')) ? join(DATA, 'cove.db') : null

describe.skipIf(!db)('finish reports on real data', () => {
  it('reports results and questions, leaves progress notes out, and finds WD-231', () => {
    const d = new Database(db!, { readonly: true })
    const workers = d
      .prepare(
        `SELECT c.id, c.title, c.ticketNumber AS ticket, w.name AS project FROM chats c
         JOIN workspaces w ON w.conductorChatId = c.conductorParentId`
      )
      .all() as { id: string; title: string; ticket: number | null; project: string }[]
    const rows: { project: string; ticket: number | null; kind?: string; why: string; text: string; report: boolean }[] = []
    for (const w of workers) {
      let last = ''
      for (const e of d
        .prepare(`SELECT kind, data FROM chat_events WHERE chatId = ? AND kind IN ('assistant','user','turn_end') ORDER BY seq`)
        .iterate(w.id) as Iterable<{ kind: string; data: string }>) {
        const j = JSON.parse(e.data) as { text?: string; ok?: boolean }
        if (e.kind === 'user') last = ''
        else if (e.kind === 'assistant' && j.text) last = j.text
        else if (e.kind === 'turn_end' && last) {
          const f = finishKind(last, { ok: j.ok !== false })
          rows.push({ project: w.project, ticket: w.ticket, kind: f.kind, why: f.why, report: f.report, text: last })
          last = ''
        }
      }
    }
    d.close()
    const reported = rows.filter((r) => r.report)
    const by = (k?: string): number => reported.filter((r) => r.kind === k).length
    console.log(
      `turn ends ${rows.length}, agents ${workers.length}, reported ${reported.length} (done ${by('done')}, needs-you ${by('needs-you')}, result ${by('result')})`
    )
    if (process.env.FINISH_REPORT)
      writeFileSync(
        process.env.FINISH_REPORT,
        JSON.stringify(
          rows.map((r) => ({ ...r, text: r.text.length > 400 ? `${r.text.slice(0, 200)} … ${r.text.slice(-200)}` : r.text })),
          null,
          1
        )
      )
    // WD-231's finish (#123 in wepush, DONE with three screenshots) is among the reported.
    expect(
      reported.some((r) => r.project === 'wepush' && r.ticket === 123 && r.kind === 'done' && /reliability as a word/.test(r.text))
    ).toBe(true)
    // Every DONE status line is reported; no one-line note is.
    expect(rows.filter((r) => /\n\s*\**DONE\**\s*$/.test(r.text) && !r.report)).toEqual([])
    expect(reported.filter((r) => r.text.trim().length < 40 && r.kind === 'result')).toEqual([])
  })
})
