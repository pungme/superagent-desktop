import { describe, it, expect } from 'vitest'
import Database from 'better-sqlite3'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { dirname, join, sep } from 'path'
import { settleForClose } from './close-guard-core'
import { unsavedFiles } from './conductor-cleanup-core'
import { isRepoSet, setMembers } from './repo-set'

/**
 * Opt-in: the agents already closed with "kept: unsaved work" (the folder cleanup's `folderKept`
 * 'dirty' in a CLONE of the real cove.db), settled the way the close guard settles them now.
 *
 *   CLOSE_GUARD_DATA=<clone folder> CLOSE_GUARD_OUT=<file.json> [CLOSE_GUARD_WRITE=1] npx vitest run src/main/close-guard-real.test.ts
 *
 * Without CLOSE_GUARD_WRITE it only reads (what it would do). With it, it writes into the agents'
 * real folders exactly what the guard writes: commits + rescue branches for real work, copies of
 * settings in `<project>/.superagent/from-agents/`, pictures into the copy's `.superagent/`, and
 * removes temporary files. Never a folder a process works in, never the project folder. The
 * database is only read.
 */
const DATA = process.env.CLOSE_GUARD_DATA
const OUT = process.env.CLOSE_GUARD_OUT
const WRITE = process.env.CLOSE_GUARD_WRITE === '1'

async function unsavedCount(cwd: string): Promise<number | null> {
  if (!existsSync(cwd)) return 0
  const members = isRepoSet(cwd) ? setMembers(cwd).map((m) => m.path) : [cwd]
  let n = 0
  for (const m of members) {
    const f = await unsavedFiles(m)
    if (f === null) return null
    n += f.length
  }
  return n
}

function cwdsInUse(): string[] {
  try {
    const out = execFileSync('lsof', ['-a', '-d', 'cwd', '-Fn'], { encoding: 'utf8', maxBuffer: 64 << 20 })
    return out
      .split('\n')
      .filter((l) => l.startsWith('n'))
      .map((l) => l.slice(1))
  } catch (e) {
    const out = (e as { stdout?: string }).stdout ?? ''
    return out
      .split('\n')
      .filter((l) => l.startsWith('n'))
      .map((l) => l.slice(1))
  }
}

describe.skipIf(!DATA)('settle the agents already closed with unsaved work (real data)', () => {
  it('counts them and settles each', { timeout: 30 * 60_000 }, async () => {
    const db = new Database(join(DATA!, 'cove.db'), { readonly: true, fileMustExist: true })
    const state = JSON.parse(
      (db.prepare("SELECT value FROM kv WHERE key = 'conductor.cleanupState'").get() as { value: string }).value
    ) as { folderKept: Record<string, string> }
    const ids = Object.entries(state.folderKept)
      .filter(([, r]) => r === 'dirty')
      .map(([id]) => id)
    const inUse = cwdsInUse()
    const rows: Record<string, unknown>[] = []
    for (const id of ids) {
      const r = db
        .prepare(
          `SELECT c.title, c.ticketNumber AS ticket, c.cwd, c.conductorClosedAt AS closedAt, c.conductorReviewOf AS reviewOf,
                  w.name AS project, w.path AS projectPath
             FROM chats c JOIN workspaces w ON w.id = c.workspaceId WHERE c.id = ?`
        )
        .get(id) as
        | {
            title: string
            ticket: number | null
            cwd: string | null
            closedAt: number | null
            reviewOf: string | null
            project: string
            projectPath: string
          }
        | undefined
      if (!r || r.closedAt == null) continue
      const cwd = r.cwd ?? ''
      const busy = !!cwd && inUse.some((c) => c === cwd || c.startsWith(cwd + sep))
      const before = cwd ? await unsavedCount(cwd) : 0
      const s = busy
        ? { verdict: 'skipped: a process works in it', words: '', details: [] as string[], acted: false }
        : await settleForClose(
            {
              cwd,
              projectPath: r.projectPath,
              title: r.title ?? '',
              ticket: r.ticket,
              reviewer: !!r.reviewOf || /^review\s*:/i.test(r.title ?? '')
            },
            { write: WRITE }
          )
      const after = cwd ? await unsavedCount(cwd) : 0
      rows.push({
        chat: id.slice(0, 8),
        project: r.project,
        ticket: r.ticket,
        title: r.title,
        reviewer: !!r.reviewOf,
        before,
        verdict: s.verdict,
        words: s.words,
        after,
        details: s.details
      })
    }
    const count = (f: (x: Record<string, unknown>) => boolean): number => rows.filter(f).length
    const summary = {
      write: WRITE,
      closedWithUnsaved: rows.length,
      reviewers: count((x) => !!x.reviewer),
      unsavedBefore: count((x) => (x.before as number | null) !== 0),
      unsavedAfter: count((x) => (x.after as number | null) !== 0),
      settled: count((x) => x.verdict === 'close'),
      ask: count((x) => x.verdict === 'ask'),
      keep: count((x) => x.verdict === 'keep'),
      skipped: count((x) => String(x.verdict).startsWith('skipped'))
    }
    if (OUT) {
      mkdirSync(dirname(OUT), { recursive: true })
      writeFileSync(OUT, JSON.stringify({ summary, rows }, null, 1))
    }
    console.log(JSON.stringify(summary))
    expect(rows.length).toBeGreaterThan(0)
  })
})
