/**
 * Opt-in census of agent titles on a COPY of the real stores (never the live ones): every agent of
 * every project's Conductor, whether its title is a placeholder, why, and what the rename rule does
 * with it (by = who titled it, from kv; absent on rows from before the rule).
 *
 *   TITLES_DATA=<folder with cove.db> TITLES_OUT=<file.md> npx vitest run src/shared/agent-title-real.test.ts
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TITLE_BY_KEY, parseBy, placeholderReason, retitleDecision } from './agent-title'
import { trackerKey } from './conductor'

const DATA = process.env.TITLES_DATA

function q<T>(db: string, sql: string): T[] {
  const out = execFileSync('/usr/bin/sqlite3', ['-readonly', '-json', db, sql], {
    maxBuffer: 512 * 1024 * 1024
  }).toString()
  return out.trim() ? (JSON.parse(out) as T[]) : []
}

describe.skipIf(!DATA)('agent titles (real stores)', () => {
  it('lists every placeholder title', { timeout: 120_000 }, () => {
    const db = join(DATA!, 'cove.db')
    const rows = q<{
      id: string
      project: string
      ticket: number
      title: string | null
      closed: number | null
      brief: string | null
    }>(
      db,
      `SELECT c.id, w.name AS project, c.ticketNumber AS ticket, c.title, c.conductorClosedAt AS closed,
         (SELECT json_extract(e.data, '$.text') FROM chat_events e WHERE e.chatId = c.id AND e.kind = 'user'
            AND coalesce(json_extract(e.data, '$.source'), '') != 'superagent' ORDER BY e.seq LIMIT 1) AS brief
       FROM chats c JOIN workspaces w ON w.id = c.workspaceId
       WHERE c.conductorParentId IS NOT NULL ORDER BY w.name, c.ticketNumber`
    )
    const by = new Map(
      q<{ key: string; value: string }>(
        db,
        `SELECT key, value FROM kv WHERE key LIKE '${TITLE_BY_KEY}%'`
      ).map((r) => [r.key.slice(TITLE_BY_KEY.length), parseBy(r.value)])
    )
    const lines = [
      '| project | # | title | open | placeholder | rule |',
      '|---|---|---|---|---|---|'
    ]
    let open = 0
    let openPlaceholders = 0
    let allPlaceholders = 0
    for (const r of rows) {
      const why = placeholderReason(r.title, {
        firstMessage: r.brief,
        byConductor: by.get(r.id) === 'conductor'
      })
      const d = retitleDecision({
        title: r.title,
        by: by.get(r.id) ?? null,
        record: null,
        topic: trackerKey(r.title ?? '') ?? '',
        firstMessage: r.brief,
        closed: r.closed != null
      })
      if (r.closed == null) open++
      if (why) {
        allPlaceholders++
        if (r.closed == null) openPlaceholders++
        lines.push(
          `| ${r.project} | ${r.ticket} | ${r.title ?? ''} | ${r.closed == null ? 'open' : 'closed'} | ${why} | ${d.go ? 'renamed' : d.why} |`
        )
      }
    }
    const head = `${rows.length} agents (${open} open): ${allPlaceholders} placeholder titles, ${openPlaceholders} of them open.`
    if (process.env.TITLES_OUT)
      writeFileSync(process.env.TITLES_OUT, `${head}\n\n${lines.join('\n')}\n`)
    console.log(head + '\n' + lines.join('\n'))
    expect(rows.length).toBeGreaterThan(0)
  })
})
