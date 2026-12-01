/**
 * Opt-in: every open Conductor agent of a COPY of the real stores, judged by the saved state (what
 * the cards show before rules v6) and by the strict rule (what `recomputeStates` saves on the next
 * start), plus what the iPhone showed (an idle agent with a summary read as Done there).
 *
 *   DONE_AUDIT_DATA=<folder with cove.db> DONE_AUDIT_OUT=<file.md> npx vitest run src/shared/done-audit-real.test.ts
 *
 * Read-only: the database is opened by /usr/bin/sqlite3 with -readonly.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  afterLastReply,
  agentStatus,
  judgeReply,
  legacyStatus,
  STATE_WORD
} from './conductor-state'
import { stateLabel } from './conductor'
import { readShipFacts } from '../main/ship-facts'

const DATA = process.env.DONE_AUDIT_DATA
const LIMIT_LINE =
  /you(?:'ve| have) (?:hit|reached) your (?:usage )?limit|usage limit reached|limit (?:will )?resets?/i

function q<T>(db: string, sql: string): T[] {
  const out = execFileSync('/usr/bin/sqlite3', ['-readonly', '-json', db, sql], {
    maxBuffer: 512 * 1024 * 1024
  }).toString()
  return out.trim() ? (JSON.parse(out) as T[]) : []
}

describe.skipIf(!DATA)('strict Done on the real stores', () => {
  it(
    'lists every agent shown as Done and what the new rule says',
    { timeout: 120_000 },
    async () => {
      const db = join(DATA!, 'cove.db')
      const rows = q<{
        id: string
        project: string
        ticket: number | null
        title: string
        state: string | null
        why: string | null
        by: string | null
        summary: string | null
        cwd: string | null
        path: string | null
      }>(
        db,
        `SELECT c.id, w.name AS project, c.ticketNumber AS ticket, c.title, c.conductorState AS state,
              c.conductorStateWhy AS why, c.conductorStateBy AS by, c.conductorSummary AS summary, c.cwd AS cwd, w.path AS path
         FROM chats c JOIN workspaces w ON c.conductorParentId = w.conductorChatId
        WHERE c.conductorClosedAt IS NULL ORDER BY w.name, c.ticketNumber`
      )
      const table: string[] = [
        '| Project | # | Agent | Shown now (desktop) | iPhone now | New rule | Why |',
        '|---|---|---|---|---|---|---|'
      ]
      let doneBefore = 0
      let doneAfter = 0
      let phoneDone = 0
      let readyAfter = 0
      for (const r of rows) {
        const saved = r.state
          ? { state: r.state as never, why: r.why ?? undefined, by: (r.by ?? 'agent') as never }
          : null
        const before = agentStatus({
          closed: false,
          approval: false,
          ask: false,
          generating: false,
          background: 0,
          saved
        })
        const events = q<{ kind: string; data: string }>(
          db,
          `SELECT kind, data FROM (SELECT seq, kind, data FROM chat_events WHERE chatId='${r.id}' ORDER BY seq DESC LIMIT 400) ORDER BY seq`
        )
        const latest = afterLastReply(events)
        let after: { state: string; why?: string }
        if (r.by === 'person' || (r.by === 'conductor' && r.state !== 'done')) after = before
        else if (latest.after !== 'nothing') after = { state: 'waiting', why: latest.after }
        else if (!latest.reply) after = { state: 'waiting', why: 'no report yet' }
        else if (LIMIT_LINE.test(latest.reply) && latest.reply.length < 300)
          after = { state: 'waiting', why: 'usage limit' }
        else {
          const j = judgeReply(latest.reply)
          after = agentStatus({
            closed: false,
            approval: false,
            ask: j.state === 'needs-you',
            generating: false,
            background: 0,
            saved: { ...j, by: 'agent' }
          })
          // Done-done is on main, and says where it shipped (read-only git on the real checkouts).
          if (after.state === 'done') {
            const ship = await readShipFacts({
              cwd: r.cwd,
              projectPath: r.path,
              reply: latest.reply,
              unmergedOf: () => undefined
            })
            after = agentStatus({
              closed: false,
              approval: false,
              ask: false,
              generating: false,
              background: 0,
              saved: { ...j, by: 'agent' },
              unmerged: ship.unmerged,
              ...(ship.words ? { shipped: ship.words } : {})
            })
          }
        }
        // The phone before this fix: Mac's legacy status, Done when idle with a summary.
        const phone =
          legacyStatus(before.state) === 'idle' && (r.summary ?? '').trim()
            ? 'Done'
            : STATE_WORD[before.state]
        if (before.state === 'done') doneBefore++
        if (after.state === 'done') doneAfter++
        if (after.state === 'ready') readyAfter++
        if (phone === 'Done') phoneDone++
        if (
          before.state !== 'done' &&
          phone !== 'Done' &&
          after.state !== 'done' &&
          after.state !== 'ready'
        )
          continue
        const label = (s: { state: string; why?: string }) =>
          stateLabel({ status: 'idle', state: s.state as never, stateWhy: s.why }).replace(
            /\|/g,
            '/'
          )
        table.push(
          `| ${r.project} | ${r.ticket ?? ''} | ${r.title.replace(/\|/g, '/').slice(0, 48)} | ${label(before)}${r.by && r.by !== 'agent' ? ` (marked by ${r.by})` : ''} | ${phone} | ${label(after)} | ${(after.why ?? 'DONE line, nothing open').replace(/\|/g, '/').slice(0, 110)} |`
        )
      }
      const md = `Open agents: ${rows.length}. Desktop Done before: ${doneBefore}. iPhone Done before: ${phoneDone}. Done under the new rule: ${doneAfter}, Ready to check: ${readyAfter}.\n\n${table.join('\n')}\n`
      if (process.env.DONE_AUDIT_OUT) writeFileSync(process.env.DONE_AUDIT_OUT, md)
      process.stdout.write(md)
      expect(rows.length).toBeGreaterThan(0)
    }
  )
})
