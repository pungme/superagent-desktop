/**
 * Opt-in replay of the Conductor's own tidying on a COPY of the real stores (never the live ones):
 * for every open agent of one project, what it reads now (saved), what the rules say after a heartbeat
 * (negation fix, Ready → Done when its wait is over, seen = relayed and answered, auto-close).
 *
 *   AUTOCLEAR_DATA=<folder with cove.db> AUTOCLEAR_PROJECT=superagent AUTOCLEAR_OUT=<file.md> \
 *     npx vitest run src/shared/conductor-autoclear-real.test.ts
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterLastReply, agentStatus, judgeReply } from './conductor-state'
import { autoCloseDecision } from './conductor-autoclose'
import { relayedAndAnswered } from './conductor-close'
import { readySatisfied } from './conductor-ready'
import { readShipFacts } from '../main/ship-facts'

const DATA = process.env.AUTOCLEAR_DATA
const PROJECT = process.env.AUTOCLEAR_PROJECT ?? 'superagent'

function q<T>(db: string, sql: string): T[] {
  const out = execFileSync('/usr/bin/sqlite3', ['-readonly', '-json', db, sql], {
    maxBuffer: 512 * 1024 * 1024
  }).toString()
  return out.trim() ? (JSON.parse(out) as T[]) : []
}

describe.skipIf(!DATA)('the Conductor clears finished agents (real stores)', () => {
  it('replays the project list', { timeout: 300_000 }, async () => {
    const db = join(DATA!, 'cove.db')
    const rows = q<{
      id: string
      ticket: number | null
      title: string
      state: string | null
      why: string | null
      by: string | null
      cwd: string | null
      path: string | null
      main: string
    }>(
      db,
      `SELECT c.id, c.ticketNumber AS ticket, c.title, c.conductorState AS state, c.conductorStateWhy AS why,
              c.conductorStateBy AS by, c.cwd AS cwd, w.path AS path, w.conductorChatId AS main
         FROM chats c JOIN workspaces w ON c.conductorParentId = w.conductorChatId
        WHERE w.name = '${PROJECT}' AND c.conductorClosedAt IS NULL ORDER BY c.ticketNumber`
    )
    const mainId = rows[0]?.main
    const mainEvents = mainId
      ? q<{ ts: number; kind: string; data: string }>(
          db,
          `SELECT ts, kind, data FROM (SELECT seq, ts, kind, data FROM chat_events WHERE chatId='${mainId}' ORDER BY seq DESC LIMIT 1500) ORDER BY seq`
        )
      : []
    const persons = mainEvents
      .filter((e) => e.kind === 'user')
      .filter((e) => {
        const d = JSON.parse(e.data) as { text?: string; source?: string }
        return d.text && d.source !== 'superagent' && !/^\s*\[(?:Superagent|Conductor)\]/.test(d.text)
      })
      .map((e) => e.ts)
    const now = Date.now()
    const out: string[] = ['| # | Agent | Now | After a heartbeat |', '|---|---|---|---|']
    const open: string[] = []
    for (const r of rows) {
      const events = q<{ ts: number; kind: string; data: string }>(
        db,
        `SELECT ts, kind, data FROM (SELECT seq, ts, kind, data FROM chat_events WHERE chatId='${r.id}' ORDER BY seq DESC LIMIT 400) ORDER BY seq`
      )
      const last = afterLastReply(events)
      const lastTs = [...events].reverse().find((e) => e.kind === 'assistant')?.ts ?? 0
      const now0 = `${r.state ?? '?'}${r.why ? ` · ${r.why.slice(0, 50)}` : ''}${r.by && r.by !== 'agent' ? ` (by ${r.by})` : ''}`
      let after = now0
      let closes = false
      if (r.by === 'agent' || !r.by) {
        if (last.after !== 'nothing' || !last.reply) after = `${r.state} (unchanged: ${last.after})`
        else {
          const j = judgeReply(last.reply)
          let state: string = j.state
          let why = j.why
          const ship = await readShipFacts({
            cwd: r.cwd,
            projectPath: r.path,
            reply: last.reply,
            unmergedOf: () => undefined
          })
          if (state === 'ready') {
            const ok = readySatisfied({
              why: j.why ?? '',
              reply: last.reply,
              shipKnown: true,
              unmerged: ship.unmerged,
              words: ship.words
            })
            if (ok != null) {
              state = 'done'
              why = ok
            }
          }
          const st = agentStatus({
            closed: false,
            approval: false,
            ask: j.state === 'needs-you',
            generating: false,
            background: 0,
            saved: { state: state as never, why, by: 'agent' },
            unmerged: ship.unmerged,
            ...(ship.words ? { shipped: ship.words } : {})
          })
          after = `${st.state}${st.why ? ` · ${st.why.slice(0, 50)}` : ''}`
          if (st.state === 'done') {
            const relays = mainEvents
              .filter((e) => e.kind === 'assistant')
              .filter((e) => {
                const t = (JSON.parse(e.data) as { text?: string }).text ?? ''
                return new RegExp(`#${r.ticket}(?!\\d)`).test(t) && /finish|done|ready to check|shipped|live|report/i.test(t)
              })
              .map((e) => e.ts)
            const seen = relayedAndAnswered(relays, persons, lastTs)
            const d = autoCloseDecision({
              now,
              state: 'done',
              handMark: false,
              reviewer: /^review\s*:/i.test(r.title),
              shipKnown: true,
              unmerged: ship.unmerged,
              doneAt: lastTs,
              reportedAt: relays.length ? Math.max(...relays) : null,
              agentSeenAt: seen,
              mainSeenAt: null
            })
            closes = d.close
            after += closes ? ` → CLOSED (${d.why})` : ` → stays (${d.why})`
          }
        }
      }
      if (!closes) open.push(`#${r.ticket}`)
      out.push(`| ${r.ticket} | ${r.title.replace(/\|/g, '/').slice(0, 44)} | ${now0.replace(/\|/g, '/')} | ${after.replace(/\|/g, '/')} |`)
    }
    const md = `Open before: ${rows.length}. Open after a heartbeat: ${open.length} (${open.join(', ')}).\n\n${out.join('\n')}\n`
    if (process.env.AUTOCLEAR_OUT) writeFileSync(process.env.AUTOCLEAR_OUT, md)
    process.stdout.write(md)
    expect(rows.length).toBeGreaterThan(0)
  })
})
