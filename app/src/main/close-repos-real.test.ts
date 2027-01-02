import { it } from 'vitest'
import Database from 'better-sqlite3'
import { existsSync, writeFileSync } from 'fs'
import { join } from 'path'
import { settleForClose } from './close-guard-core'
import { folderGitLine } from './folder-git'
import { freshGit } from './session-git'
import { isRepoSet, setMembers } from './repo-set'

/**
 * What the close gate says of the real agents, before and after folder-git.ts. Reads only (nothing is closed,
 * git's optional index write is off). Opt-in, on a clone of a data_copy:
 *   CLOSE_REPOS_DATA=<clone folder> CLOSE_REPOS_OUT=<file.json> npx vitest run src/main/close-repos-real.test.ts
 */
const DATA = process.env.CLOSE_REPOS_DATA
it.skipIf(!DATA)('every real agent folder answers', { timeout: 600_000 }, async () => {
  process.env.GIT_OPTIONAL_LOCKS = '0'
  const db = new Database(join(DATA!, 'cove.db'), { readonly: true })
  const rows = (
    db
      .prepare(
        `SELECT c.ticketNumber AS ticket, c.title, c.cwd, c.conductorClosedAt AS closedAt, c.conductorReviewOf AS reviewOf, w.path, w.name
           FROM chats c JOIN workspaces w ON w.id = c.workspaceId WHERE c.ticketNumber IS NOT NULL AND c.cwd LIKE '%/.worktrees/%'`
      )
      .all() as { ticket: number; title: string; cwd: string; closedAt: number | null; reviewOf: string | null; path: string; name: string }[]
  ).filter((r) => existsSync(r.cwd) && isRepoSet(r.cwd))
  const out: unknown[] = []
  const left = [...rows]
  const one = async (): Promise<void> => {
    for (let r = left.shift(); r; r = left.shift()) {
      const before = await freshGit(r.cwd)
      const s = await settleForClose(
        { cwd: r.cwd, projectPath: r.path, title: r.title, ticket: r.ticket, reviewer: !!r.reviewOf || /^review/i.test(r.title) },
        { write: false, strict: true }
      )
      out.push({
        ticket: r.ticket,
        project: r.name,
        open: r.closedAt == null,
        repos: setMembers(r.cwd).map((m) => m.name),
        before: before.unmerged === undefined ? 'could not read' : 'read',
        line: await folderGitLine(r.cwd),
        close: `${s.verdict}${s.why ? ` (${s.why})` : ''}: ${s.words}`
      })
    }
  }
  await Promise.all([one(), one(), one(), one()])
  writeFileSync(process.env.CLOSE_REPOS_OUT!, JSON.stringify(out, null, 1))
})
