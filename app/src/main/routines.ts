import { ipcMain, BrowserWindow, Notification, powerMonitor } from 'electron'
import type Database from 'better-sqlite3'
import { randomUUID } from 'crypto'
import { ensureOffscreenPane, destroyBrowserPane } from './browser'
import { navigate } from './automation'
import { writeWorkspaceMcpConfig, workspaceMcpUrl } from './mcp'
import { getDb, kvGet } from './store'
import { runClaudeRoutine } from './claude/routine'
import { runCodexRoutine } from './codex/routine'
import { runAntigravityRoutine } from './antigravity/routine'
import { broadcastToWindows, SHARED_BROWSER_PARTITION, routinePaneId } from './util'
import { DEFAULT_PROVIDER, toProvider, type AgentProvider } from '../shared/agent-provider'
import type { RoutineStep } from './agent-backend'
import { accountEnv, listAccounts, markLimited } from './accounts'
import { nextSlot, parseSchedule } from '../shared/app-schedule'
import { HEADLESS_RULE } from '../shared/headless'
import { appJobRunner, settleOwnJobs, startedJobs, type CutRun, type OwnRun } from './user-app-own'
import { nextRunAt, runOnBestAccount, type AccountRunResult } from './routine-accounts'

/**
 * Routines — scheduled natural-language browser tasks.
 * "Check my site every hour" typed once, run on a local ticker.
 *
 * Design (from the servus-ai learnings, adapted to Superagent):
 *  - the NL prompt IS the stored artifact, re-planned fresh each run
 *  - a 60s main-process ticker (survives renderer reloads), one catch-up run max
 *  - each run = one headless turn of whichever agent is selected, scoped to an
 *    offscreen browser pane that shares the workspace's cookies, so scheduled
 *    runs never steal the viewport
 *  - guardrails: wall-clock timeout + max turns
 *  - honest limit: only runs while Superagent is open (session cookies are local)
 */

export const MIN_INTERVAL_MS = 60 * 60 * 1000 // 60 minutes — enforced floor
const RUN_TIMEOUT_MS = 8 * 60 * 1000
const MAX_TURNS = 50

// Routine runs are headless with no user watching. Steer the agent to act
// directly and stop re-verifying — obsessive re-checks used to burn the whole
// turn budget before the task finished (so it ended with no summary → "error").
export const ROUTINE_SYSTEM_PROMPT =
  'You are running as an automated background routine in Superagent — headless, with no user ' +
  'watching. Work efficiently and finish within your turn budget: take the needed actions directly, ' +
  'and verify results at most once. Do NOT repeatedly re-read the page or re-check state after each ' +
  'step. When the task is done (or as done as it can be), stop and end with a one-line summary of ' +
  'what you accomplished (e.g. "Followed 5 accounts"). ' +
  HEADLESS_RULE

/** Clamp a requested interval to the 60-minute floor. Pure — unit tested. */
export function flooredInterval(ms: number): number {
  return Math.max(MIN_INTERVAL_MS, ms)
}

export interface Routine {
  id: string
  workspaceId: string
  workspacePath: string
  prompt: string
  intervalMs: number
  enabled: number
  nextRunAt: number
  lastRunAt: number | null
  lastRunStatus: 'ok' | 'error' | 'running' | 'skipped' | null
  lastRunSummary: string | null
  lastRunTranscript: string | null
  runCount: number
  lastRunTokens: number
  /** The conversation that set it up, when an agent did; shown under that chat. */
  chatId: string | null
  /** An app whose agent works by itself: the run is a message into its own chat, at `schedule`
   *  (shared/app-schedule.ts), not a headless one (main/user-app-own.ts). */
  appId: string | null
  schedule: string | null
}

let db: Database.Database
let ticker: ReturnType<typeof setInterval> | null = null
const running = new Set<string>()

function initDb(): void {
  // Reuse the shared connection opened by the store (no second handle on cove.db).
  db = getDb()
  db.exec(`
    CREATE TABLE IF NOT EXISTS routines (
      id TEXT PRIMARY KEY,
      workspaceId TEXT NOT NULL,
      workspacePath TEXT NOT NULL,
      prompt TEXT NOT NULL,
      intervalMs INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      nextRunAt INTEGER NOT NULL,
      lastRunAt INTEGER,
      lastRunStatus TEXT,
      lastRunSummary TEXT
    );
  `)
  // Added later: the last run's transcript (thinking + tool calls + text), stored
  // as a JSON RoutineStep[] so the user can inspect what a routine actually did.
  const cols = db.prepare('PRAGMA table_info(routines)').all() as { name: string }[]
  if (!cols.some((c) => c.name === 'lastRunTranscript')) {
    db.exec('ALTER TABLE routines ADD COLUMN lastRunTranscript TEXT')
  }
  // Total times this routine has run (shown in the UI).
  if (!cols.some((c) => c.name === 'runCount')) {
    db.exec('ALTER TABLE routines ADD COLUMN runCount INTEGER NOT NULL DEFAULT 0')
    // A routine that already has a last run has run at least once — don't show "0 runs".
    db.exec('UPDATE routines SET runCount = 1 WHERE lastRunAt IS NOT NULL')
  }
  // Tokens the last run used (input + output + cache), shown in the run viewer.
  if (!cols.some((c) => c.name === 'lastRunTokens')) {
    db.exec('ALTER TABLE routines ADD COLUMN lastRunTokens INTEGER NOT NULL DEFAULT 0')
  }
  // The conversation that set it up, so the sidebar shows it under that chat
  // and not loose under the project.
  if (!cols.some((c) => c.name === 'chatId')) {
    db.exec('ALTER TABLE routines ADD COLUMN chatId TEXT')
  }
  for (const c of ['appId', 'schedule'])
    if (!cols.some((x) => x.name === c)) db.exec(`ALTER TABLE routines ADD COLUMN ${c} TEXT`)
  // One row per run, so the overview can show a routine's history and what its
  // runs cost; the routine row itself only keeps the latest.
  db.exec(`
    CREATE TABLE IF NOT EXISTS routine_runs (
      id TEXT PRIMARY KEY,
      routineId TEXT NOT NULL,
      startedAt INTEGER NOT NULL,
      endedAt INTEGER,
      status TEXT NOT NULL,
      tokens INTEGER NOT NULL DEFAULT 0,
      summary TEXT
    );
    CREATE INDEX IF NOT EXISTS routine_runs_by_routine ON routine_runs (routineId, startedAt DESC);
  `)
  // A routine that ran before the history existed keeps its latest run in it.
  db.exec(`
    INSERT INTO routine_runs (id, routineId, startedAt, endedAt, status, tokens, summary)
    SELECT 'seed-' || r.id, r.id, r.lastRunAt, r.lastRunAt, r.lastRunStatus, r.lastRunTokens, r.lastRunSummary
    FROM routines r
    WHERE r.lastRunAt IS NOT NULL AND r.lastRunStatus IN ('ok', 'error')
      AND NOT EXISTS (SELECT 1 FROM routine_runs x WHERE x.routineId = r.id)
  `)
  backfillRoutineChats()
}

/** Runs kept per routine. */
export const RUNS_KEPT = 30

export interface RoutineRun {
  id: string
  routineId: string
  startedAt: number
  endedAt: number | null
  status: 'ok' | 'error' | 'running' | 'skipped'
  tokens: number
  summary: string | null
}

/** A routine's runs, newest first; every routine's when no id is given. */
export function listRoutineRuns(routineId?: string, limit = RUNS_KEPT): RoutineRun[] {
  const n = Math.max(1, Math.min(limit, 500))
  const rows = routineId
    ? db
        .prepare('SELECT * FROM routine_runs WHERE routineId = ? ORDER BY startedAt DESC LIMIT ?')
        .all(routineId, n)
    : db.prepare('SELECT * FROM routine_runs ORDER BY startedAt DESC LIMIT ?').all(n * 20)
  return rows as RoutineRun[]
}

/**
 * Change what a routine says or how often it runs, in place. The interval keeps
 * its floor; a changed interval counts from now, so slowing a routine down
 * takes effect at once instead of after the old slot.
 */
export function updateRoutine(
  id: string,
  patch: { prompt?: string; intervalMs?: number }
): boolean {
  const row = db.prepare('SELECT intervalMs, appId FROM routines WHERE id = ?').get(id) as
    { intervalMs: number; appId: string | null } | undefined
  // An app's agent does what the person switched on above the app, then: nothing else changes it.
  if (!row || row.appId) return false
  if (typeof patch.prompt === 'string') {
    const prompt = patch.prompt.trim()
    if (!prompt) return false
    db.prepare('UPDATE routines SET prompt = ? WHERE id = ?').run(prompt, id)
  }
  if (typeof patch.intervalMs === 'number' && Number.isFinite(patch.intervalMs)) {
    const interval = flooredInterval(patch.intervalMs)
    if (interval !== row.intervalMs)
      db.prepare('UPDATE routines SET intervalMs = ?, nextRunAt = ? WHERE id = ?').run(
        interval,
        nowMs() + interval,
        id
      )
  }
  return true
}

/**
 * Routines made before the chat was recorded: find the conversation whose agent
 * called create_routine with this prompt (the call is in its event log, the
 * prompt cut short there) and record it. Once per routine; one that matches
 * nothing stays with the project.
 */
function backfillRoutineChats(): void {
  try {
    const todo = db
      .prepare('SELECT id, workspaceId, prompt FROM routines WHERE chatId IS NULL')
      .all() as { id: string; workspaceId: string; prompt: string }[]
    if (!todo.length) return
    const find = db.prepare(
      `SELECT e.chatId AS chatId, e.data AS data FROM chat_events e JOIN chats c ON c.id = e.chatId
       WHERE c.workspaceId = ? AND e.kind = 'tool' AND e.data LIKE '%create_routine%'`
    )
    const set = db.prepare('UPDATE routines SET chatId = ? WHERE id = ?')
    for (const r of todo) {
      const head = r.prompt.slice(0, 60)
      for (const row of find.all(r.workspaceId) as { chatId: string; data: string }[]) {
        let detail = ''
        try {
          detail = String((JSON.parse(row.data) as { detail?: string }).detail ?? '')
        } catch {
          continue
        }
        const d = detail.slice(0, 60)
        if (d.length >= 20 && (head.startsWith(d) || d.startsWith(head))) {
          set.run(row.chatId, r.id)
          break
        }
      }
    }
  } catch {
    /* a log that cannot be read leaves the routines with their project */
  }
}

/** Re-exported so existing importers of the routine transcript shape keep working. */
export type { RoutineStep } from './agent-backend'

/** Which agent a scheduled run uses: whatever the app is currently set to. */
function routineProvider(): AgentProvider {
  try {
    return toProvider(kvGet('cove.provider'))
  } catch {
    return DEFAULT_PROVIDER
  }
}

export function listRoutines(workspaceId?: string): Routine[] {
  const rows = workspaceId
    ? db.prepare('SELECT * FROM routines WHERE workspaceId = ? ORDER BY nextRunAt').all(workspaceId)
    : db.prepare('SELECT * FROM routines ORDER BY nextRunAt').all()
  return rows as Routine[]
}

export function createRoutine(
  workspaceId: string,
  workspacePath: string,
  prompt: string,
  intervalMs: number,
  chatId: string | null = null
): Routine {
  const id = randomUUID()
  const interval = flooredInterval(intervalMs)
  const now = nowMs()
  db.prepare(
    `INSERT INTO routines (id, workspaceId, workspacePath, prompt, intervalMs, enabled, nextRunAt, lastRunAt, lastRunStatus, lastRunSummary, chatId)
     VALUES (?, ?, ?, ?, ?, 1, ?, NULL, NULL, NULL, ?)`
  ).run(id, workspaceId, workspacePath, prompt, interval, now + interval, chatId)
  return db.prepare('SELECT * FROM routines WHERE id = ?').get(id) as Routine
}

/** Create a routine for a workspace, looking up its path. Used by the create_routine MCP tool. */
export function createRoutineForWorkspace(
  workspaceId: string,
  prompt: string,
  intervalMinutes: number,
  chatId: string | null = null
): { ok: boolean; message: string } {
  const ws = db.prepare('SELECT path FROM workspaces WHERE id = ?').get(workspaceId) as
    { path: string } | undefined
  if (!ws) return { ok: false, message: `Unknown workspace ${workspaceId}` }
  const requestedMs = intervalMinutes * 60 * 1000
  createRoutine(workspaceId, ws.path, prompt, requestedMs, chatId)
  broadcast()
  const floored = requestedMs < MIN_INTERVAL_MS
  return {
    ok: true,
    message: floored
      ? `Created a routine that runs every 60 minutes (the minimum). It only runs while Superagent is open.`
      : `Created a routine that runs every ${intervalMinutes} minutes. It only runs while Superagent is open.`
  }
}

export function setRoutineEnabled(id: string, enabled: boolean): void {
  db.prepare('UPDATE routines SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id)
  // Back on after a pause: at its next hour, not at once for the ones that went by.
  const r = db.prepare('SELECT schedule FROM routines WHERE id = ?').get(id) as { schedule: string | null } | undefined
  const slot = enabled && parseSchedule(r?.schedule)
  if (slot) db.prepare('UPDATE routines SET nextRunAt = ? WHERE id = ?').run(nextSlot(slot, nowMs()), id)
}

export function deleteRoutine(id: string): void {
  db.prepare('DELETE FROM routines WHERE id = ?').run(id)
  db.prepare('DELETE FROM routine_runs WHERE routineId = ?').run(id)
}

// Date.now() is fine in the Electron main process (only workflow scripts forbid it).
function nowMs(): number {
  return Date.now()
}

function notify(title: string, body: string): void {
  if (Notification.isSupported()) new Notification({ title, body }).show()
}

function broadcast(): void {
  broadcastToWindows('routines:changed')
}

/** The Routines panel's edit and app_routine_edit alike: change it, tell every window. */
export function updateRoutineAndTell(
  id: string,
  patch: { prompt?: string; intervalMinutes?: number }
): boolean {
  const ok = updateRoutine(id, {
    prompt: patch.prompt,
    intervalMs: patch.intervalMinutes === undefined ? undefined : patch.intervalMinutes * 60_000
  })
  broadcast()
  return ok
}

/** The same history as any run, and nothing else in common: no hidden browser, no agent of its own. `goOn`: the run a restart cut off. */
async function runAppRoutine(routine: Routine & { appId: string; schedule: string }, goOn?: CutRun): Promise<void> {
  const appJob = appJobRunner()
  if (!appJob || running.has(routine.id)) return
  running.add(routine.id)
  const runId = goOn?.runId ?? randomUUID()
  if (!goOn) {
    // One moment for both: a restart asks the chat what it was told since then (startedJobs).
    const at = nowMs()
    db.prepare("INSERT INTO routine_runs (id, routineId, startedAt, status) VALUES (?, ?, ?, 'running')").run(runId, routine.id, at)
    db.prepare("UPDATE routines SET lastRunStatus = 'running', lastRunAt = ?, lastRunSummary = NULL WHERE id = ?").run(at, routine.id)
  }
  broadcast()
  let r: OwnRun
  try {
    r = await appJob(routine, goOn)
  } catch (e) {
    r = { status: 'error', summary: `Its agent could not start: ${(e as Error).message}` }
  } finally {
    running.delete(routine.id)
  }
  if (r.gone) deleteRoutine(routine.id)
  if (r.changed) settleOwnJobs(db)
  if (!r.gone) {
    // The person may have picked another time, or stopped it, while it ran.
    const row = db.prepare('SELECT schedule, nextRunAt FROM routines WHERE id = ?').get(routine.id) as { schedule: string; nextRunAt: number } | undefined
    const slot = parseSchedule(row?.schedule)
    // Carried on after a restart, its time has moved on already; one that passed meanwhile is still due.
    const next = goOn && row ? row.nextRunAt : slot ? nextSlot(slot, nowMs()) : nowMs() + 864e5
    db.prepare(
      'UPDATE routines SET lastRunStatus = ?, lastRunSummary = ?, lastRunAt = ?, nextRunAt = ?, runCount = runCount + 1 WHERE id = ?'
    ).run(r.status, r.summary, nowMs(), Math.min(next, r.again ?? next), routine.id)
    db.prepare('UPDATE routine_runs SET endedAt = ?, status = ?, summary = ? WHERE id = ?').run(nowMs(), r.status, r.summary, runId)
    db.prepare(
      `DELETE FROM routine_runs WHERE routineId = ? AND id NOT IN
         (SELECT id FROM routine_runs WHERE routineId = ? ORDER BY startedAt DESC LIMIT ?)`
    ).run(routine.id, routine.id, RUNS_KEPT)
  }
  broadcast()
}

export async function runRoutine(routine: Routine): Promise<void> {
  // An app's is never run any other way.
  if (routine.appId) return runAppRoutine({ ...routine, appId: routine.appId, schedule: routine.schedule ?? '' })
  if (running.has(routine.id)) return
  running.add(routine.id)
  const runId = randomUUID()
  const startedAt = nowMs()
  db.prepare(
    "INSERT INTO routine_runs (id, routineId, startedAt, status) VALUES (?, ?, ?, 'running')"
  ).run(runId, routine.id, startedAt)
  // Reset the transcript/summary so the live viewer starts fresh for this run
  // (steps are streamed in below as they arrive, not just written at the end).
  db.prepare(
    'UPDATE routines SET lastRunStatus = ?, lastRunAt = ?, lastRunTranscript = ?, lastRunSummary = ? WHERE id = ?'
  ).run('running', nowMs(), '[]', null, routine.id)
  broadcast()

  // Offscreen pane sharing the workspace's cookies, scoped MCP config for it.
  const paneId = routinePaneId(routine.workspaceId)
  let result: AccountRunResult = {
    ok: false,
    summary: 'Run failed to start.',
    steps: [],
    tokens: 0
  }

  try {
    const win = BrowserWindow.getAllWindows()[0]
    // Match the visible pane's partition (shared for browser projects) so the
    // routine runs against the same logged-in session the user set up by hand.
    if (win) ensureOffscreenPane(win, paneId, SHARED_BROWSER_PARTITION)
    // Seed the offscreen pane with the project's last-viewed URL so the agent has a
    // real page to act on. Without this it starts on about:blank, so a prompt like
    // "refresh the Instagram page and follow 5 people" has no page — the agent reads
    // blank and stalls. Best-effort: if it fails, the agent can still navigate itself.
    const wsRow = db
      .prepare('SELECT browserUrl FROM workspaces WHERE id = ?')
      .get(routine.workspaceId) as { browserUrl?: string } | undefined
    if (wsRow?.browserUrl) {
      try {
        await navigate(paneId, wsRow.browserUrl)
      } catch {
        // ignore — the routine prompt can still drive navigation
      }
    }
    const mcpConfig = writeWorkspaceMcpConfig(paneId)

    // Routines are unattended: no streaming, no approvals, no steering. Each
    // backend runs the turn its own way and reports the same outcome — the
    // scheduler, the pane and the transcript below are the same either way.
    const provider = routineProvider()
    const run =
      provider === 'codex'
        ? runCodexRoutine
        : provider === 'antigravity'
          ? runAntigravityRoutine
          : runClaudeRoutine
    // Streams steps to the DB as they arrive so the run viewer updates live —
    // otherwise a headless run looks like nothing is happening for minutes.
    const stream = (steps: RoutineStep[]): void => {
      try {
        db.prepare('UPDATE routines SET lastRunTranscript = ? WHERE id = ?').run(
          JSON.stringify(steps),
          routine.id
        )
        broadcast()
      } catch {
        // a transient DB error mustn't kill the run
      }
    }
    const base = {
      prompt: routine.prompt,
      systemPrompt: ROUTINE_SYSTEM_PROMPT,
      cwd: routine.workspacePath,
      paneId,
      mcpConfigPath: mcpConfig,
      mcpUrl: workspaceMcpUrl(paneId),
      maxTurns: MAX_TURNS,
      timeoutMs: RUN_TIMEOUT_MS
    }
    if (provider === 'antigravity') {
      // No account of its own to pick (it signs in as the Mac does).
      result = await run({ ...base, onSteps: stream })
    } else {
      // The best account first, and another one when this one runs out, as an agent does.
      result = await runOnBestAccount({
        accounts: () => listAccounts(provider),
        now: nowMs,
        markLimited,
        attempt: (account, resume, earlier) =>
          run({
            ...base,
            accountEnv: accountEnv(account.id),
            // Codex has no conversation to resume here: it runs the prompt again.
            resume:
              provider === 'claude' && resume?.sessionId
                ? { sessionId: resume.sessionId, carryOn: resume.carryOn }
                : undefined,
            onSteps: (steps) => stream([...earlier, ...steps])
          })
      })
    }
  } catch (e) {
    result = {
      ok: false,
      summary: `Run failed to start: ${(e as Error).message}`,
      steps: [],
      tokens: 0
    }
  } finally {
    // Release the lock first so the routine can never wedge in "running" and stop
    // rescheduling, even if a later cleanup step throws.
    running.delete(routine.id)
    const status = result.skipped ? 'skipped' : result.ok ? 'ok' : 'error'
    const nextAt = nextRunAt(result, nowMs(), routine.intervalMs)
    db.prepare(
      'UPDATE routines SET lastRunStatus = ?, lastRunSummary = ?, lastRunTranscript = ?, lastRunAt = ?, nextRunAt = ?, runCount = runCount + 1, lastRunTokens = ? WHERE id = ?'
    ).run(
      status,
      result.summary,
      JSON.stringify(result.steps),
      nowMs(),
      nextAt,
      result.tokens,
      routine.id
    )
    try {
      db.prepare(
        'UPDATE routine_runs SET endedAt = ?, status = ?, tokens = ?, summary = ? WHERE id = ?'
      ).run(nowMs(), status, result.tokens, result.summary, runId)
      db.prepare(
        `DELETE FROM routine_runs WHERE routineId = ? AND id NOT IN
           (SELECT id FROM routine_runs WHERE routineId = ? ORDER BY startedAt DESC LIMIT ?)`
      ).run(routine.id, routine.id, RUNS_KEPT)
    } catch {
      // the history must never stop a routine from rescheduling
    }
    // Free the offscreen WebContentsView (cookies live in the partition, not the
    // pane, so login persists); the next run recreates it on demand.
    destroyBrowserPane(paneId)
    broadcast()
  }

  if (!result.ok && !result.skipped) {
    notify('Superagent routine failed', result.summary.slice(0, 120))
  }
}

function tick(): void {
  const now = nowMs()
  const due = db
    .prepare('SELECT * FROM routines WHERE enabled = 1 AND nextRunAt <= ?')
    .all(now) as Routine[]
  for (const routine of due) {
    // One catch-up run max: nextRunAt advances inside runRoutine, missed slots dropped.
    runRoutine(routine).catch(() => {})
  }
}

export function startRoutines(): void {
  initDb()
  // Prune orphans: a routine whose workspace no longer exists (the project was
  // deleted before routines were cleaned up on delete). Left alone it runs
  // forever, invisible in the UI, driving the browser in the background — which
  // read as "an agent keeps running though I have no routines".
  db.prepare('DELETE FROM routines WHERE workspaceId NOT IN (SELECT id FROM workspaces)').run()
  settleOwnJobs(db)
  // An app's job whose agent was told before the quit is not one of these: it goes on in its chat.
  const started = startedJobs(db)
  const goOn = appJobRunner() ? started : []
  const kept = JSON.stringify(goOn.map((g) => g.id))
  const keptRuns = JSON.stringify(goOn.map((g) => g.runId))
  // No run can survive an app restart (the in-memory `running` set and the child
  // process are both gone), so any routine still marked "running" is stale — clear
  // it, or its Run button and status would look wedged forever.
  db.prepare(
    "UPDATE routines SET lastRunStatus = 'error', lastRunSummary = ? WHERE lastRunStatus = 'running' AND id NOT IN (SELECT value FROM json_each(?))"
  ).run('Interrupted — the app restarted mid-run.', kept)
  db.prepare(
    "UPDATE routine_runs SET status = 'error', endedAt = ?, summary = ? WHERE status = 'running' AND id NOT IN (SELECT value FROM json_each(?))"
  ).run(nowMs(), 'Interrupted — the app restarted mid-run.', keptRuns)
  for (const g of goOn) {
    const r = db.prepare('SELECT * FROM routines WHERE id = ?').get(g.id) as Routine
    if (r.appId) runAppRoutine({ ...r, appId: r.appId, schedule: r.schedule ?? '' }, g).catch(() => {})
  }
  // On launch, pull any overdue routine to exactly one catch-up run (drop the backlog).
  const now = nowMs()
  const overdue = db
    .prepare('SELECT id, intervalMs FROM routines WHERE enabled = 1 AND schedule IS NULL AND nextRunAt < ?')
    .all(now - 5000) as { id: string; intervalMs: number }[]
  for (const r of overdue) {
    // Schedule the catch-up run one tick out rather than firing them all at boot.
    db.prepare('UPDATE routines SET nextRunAt = ? WHERE id = ?').run(now + 5000, r.id)
  }

  ticker = setInterval(tick, 60 * 1000)
  // Don't fire ticks while asleep; resume checks on wake.
  powerMonitor.on('resume', () => tick())
}

export function stopRoutines(): void {
  if (ticker) clearInterval(ticker)
  ticker = null
}

export function registerRoutinesIpc(): void {
  ipcMain.handle('routines:list', (_e, workspaceId?: string) => listRoutines(workspaceId))
  ipcMain.handle(
    'routines:create',
    (_e, workspaceId: string, workspacePath: string, prompt: string, intervalMinutes: number) => {
      const r = createRoutine(workspaceId, workspacePath, prompt, intervalMinutes * 60 * 1000)
      broadcast() // keep the sidebar tree + any open panel in sync
      return r
    }
  )
  ipcMain.handle('routines:runs', (_e, routineId?: string) =>
    listRoutineRuns(typeof routineId === 'string' ? routineId : undefined)
  )
  ipcMain.handle(
    'routines:update',
    (_e, id: string, patch: { prompt?: unknown; intervalMinutes?: unknown }) =>
      updateRoutineAndTell(String(id), {
        prompt: typeof patch?.prompt === 'string' ? patch.prompt : undefined,
        intervalMinutes: typeof patch?.intervalMinutes === 'number' ? patch.intervalMinutes : undefined
      })
        ? listRoutines()
        : null
  )
  ipcMain.handle('routines:setEnabled', (_e, id: string, enabled: boolean) => {
    setRoutineEnabled(id, enabled)
    broadcast()
    return listRoutines()
  })
  ipcMain.handle('routines:delete', (_e, id: string) => {
    deleteRoutine(id)
    broadcast()
    return listRoutines()
  })
  ipcMain.on('routines:runNow', (_e, id: string) => {
    const r = db.prepare('SELECT * FROM routines WHERE id = ?').get(id) as Routine | undefined
    if (r) runRoutine(r).catch(() => {})
  })
}
