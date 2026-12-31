import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { agentOf, CATALOG } from '../shared/app-catalog'
import { isInboxApp } from '../shared/inbox'
import { lastSlot, nextSlot, nominalMs, OWN_JOB_CHANGED, parseSchedule } from '../shared/app-schedule'
import { firstSentence } from '../shared/agent-card'
import type { AppOwnTime } from '../shared/user-apps'
import type { Routine } from './routines'
import type { AppRow } from './user-apps-store'

/**
 * An app's agent working by itself: a routine like any other (it is in the Routines list, and can be
 * paused or deleted there), whose run is a message into the app's own chat. So the agent has exactly
 * the tools, the folder and the permission mode it has when the person asks, and whatever it asks for
 * waits for the person. Off until the person switches it on; only for our own apps; only while
 * Superagent is open.
 *
 * One source for its words: the job in shared/app-catalog.ts, which the sheet shows. The routine keeps
 * what the person switched on, and runs only while the two are the same; else it goes off and says why.
 * No tool, page or phone changes the words or the time (`updateRoutine`), no agent switches it on or starts it.
 */
type Db = Database.Database

export function ownTime(db: Db, appId: string): AppOwnTime | undefined {
  try {
    const r = db
      .prepare('SELECT schedule, enabled, nextRunAt, lastRunStatus, lastRunSummary FROM routines WHERE appId = ?')
      .get(appId) as
      | { schedule: string; enabled: number; nextRunAt: number; lastRunStatus: string | null; lastRunSummary: string | null }
      | undefined
    if (!r) return undefined
    const missed = r.lastRunStatus === 'error' || r.lastRunStatus === 'skipped'
    return { when: r.schedule, on: !!r.enabled, next: r.nextRunAt, ...(missed && r.lastRunSummary ? { missed: r.lastRunSummary } : {}) }
  } catch {
    return undefined // no routines table yet: the list is read while the app starts
  }
}

type Which = { origin: string; catalogId: string | null }
export const ownJob = (a: Which): string | undefined => agentOf(a)?.own?.job

/** Any that would run other words than the sheet shows: off, with today's words, until the person says yes to those. */
export function settleOwnJobs(db: Db): void {
  try {
    const rows = db
      .prepare('SELECT r.id, r.prompt, a.origin, a.catalogId FROM routines r JOIN user_apps a ON a.id = r.appId')
      .all() as (Which & { id: string; prompt: string })[]
    for (const r of rows) {
      const job = ownJob(r)
      if (job && job !== r.prompt)
        db.prepare("UPDATE routines SET enabled = 0, prompt = ?, lastRunStatus = 'skipped', lastRunSummary = ? WHERE id = ?").run(job, OWN_JOB_CHANGED, r.id)
    }
  } catch {
    // no apps yet
  }
}

/** The person's switch. `when` null: stop. False when this app has nothing it can do by itself. */
export function setOwnTime(db: Db, a: AppRow, home: { workspaceId: string; cwd: string }, when: string | null, now = Date.now()): boolean {
  if (when === null) {
    db.prepare('UPDATE routines SET enabled = 0 WHERE appId = ?').run(a.id)
    return true
  }
  const own = agentOf(a)?.own
  const slot = parseSchedule(when)
  if (!own || !slot) return false
  const have = db.prepare('SELECT id FROM routines WHERE appId = ?').get(a.id) as { id: string } | undefined
  if (have)
    db.prepare(
      'UPDATE routines SET enabled = 1, prompt = ?, schedule = ?, intervalMs = ?, nextRunAt = ?, chatId = ?, lastRunStatus = NULL, lastRunSummary = NULL WHERE id = ?'
    ).run(own.job, when, nominalMs(slot), nextSlot(slot, now), a.chatId, have.id)
  else
    db.prepare(
      `INSERT INTO routines (id, workspaceId, workspacePath, prompt, intervalMs, enabled, nextRunAt, chatId, appId, schedule)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
    ).run(randomUUID(), home.workspaceId, home.cwd, own.job, nominalMs(slot), nextSlot(slot, now), a.chatId, a.id, when)
  return true
}

export function dropOwnTime(db: Db, appId: string): void {
  try {
    db.prepare('DELETE FROM routine_runs WHERE routineId IN (SELECT id FROM routines WHERE appId = ?)').run(appId)
    db.prepare('DELETE FROM routines WHERE appId = ?').run(appId)
  } catch {
    // no routines table yet
  }
}

/** What the agent is told. Opens with [Superagent]: it is not the person talking, and the chat says so. */
export function ownWords(name: string, job: string, forDay: number): string {
  const d = new Date(forDay)
  const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, '0')).join('-')
  const weekday = d.toLocaleDateString('en-US', { weekday: 'long' })
  return [
    `[Superagent] ${name} works by itself now, as the person set it up. This is the job for ${weekday}, ${day}:`,
    job,
    'Use only what is on your page and what this job names. The person may not be at the Mac: send, post, pay and delete nothing, and do not change the page. If there is nothing to do, say that in one short line and stop. Otherwise put your work in with apps_hand_in and say in one or two short lines what you did.'
  ].join('\n')
}

/** The words every job opens with, as `ownWords` writes them. */
const OWN_MARK = ' works by itself now, as the person set it up. This is the job for '
/** Cut off by a quit or a crash, and nothing more was heard of it. It is not started again. */
export const OWN_CUT = 'Superagent closed while it worked. Its chat shows how far it came.'

type Told = { seq: number; text: string }
/** The newest job Superagent gave in this chat since `since`. The chat's own log says so: it is written in the same breath as the agent is told. */
function toldJob(db: Db, chatId: string, since: number): Told | undefined {
  const r = db
    .prepare(
      `SELECT seq, json_extract(data, '$.text') AS text FROM chat_events
        WHERE chatId = ? AND kind = 'user' AND ts >= ? AND json_extract(data, '$.source') = 'superagent'
          AND instr(json_extract(data, '$.text'), ?) > 0 ORDER BY seq DESC LIMIT 1`
    )
    .get(chatId, since, OWN_MARK) as Told | undefined
  return r?.text.startsWith('[Superagent] ') ? r : undefined
}

/** What the agent said, when it had ended that job's turn itself. Cut off in the middle, its last words are no answer. */
function answerTo(db: Db, chatId: string, told: Told): string | undefined {
  const end = db
    .prepare("SELECT seq, data FROM chat_events WHERE chatId = ? AND seq > ? AND kind = 'turn_end' ORDER BY seq LIMIT 1")
    .get(chatId, told.seq) as { seq: number; data: string } | undefined
  const e = end && (JSON.parse(end.data) as { ok?: boolean; subtype?: string })
  if (!end || !e?.ok || e.subtype !== 'success') return undefined
  const said = db
    .prepare("SELECT json_extract(data, '$.text') AS text FROM chat_events WHERE chatId = ? AND seq > ? AND seq < ? AND kind = 'assistant' ORDER BY seq DESC LIMIT 1")
    .get(chatId, told.seq, end.seq) as { text: string | null } | undefined
  return said?.text ? firstSentence(said.text) : undefined
}

/** A run a restart cut off: its row in the history, and its answer when that had come already. */
export interface CutRun {
  runId: string
  answer?: string
}

/**
 * On start, before anything runs: the jobs a quit or a crash cut off after their agent was told. Each
 * has had its turn, so its time moves on at once and nothing starts it again; what it still says is
 * waited for (`goOn`). One whose agent was never told is not among them: still due, it runs once.
 * It moves to the first time after the run began: one that passed since is another day's job, still due.
 */
export function startedJobs(db: Db): (CutRun & { id: string })[] {
  let rows: { id: string; schedule: string; nextRunAt: number; lastRunAt: number; chatId: string; runId: string }[]
  try {
    rows = db
      .prepare(
        `SELECT r.id, r.schedule, r.nextRunAt, r.lastRunAt, a.chatId,
                (SELECT x.id FROM routine_runs x WHERE x.routineId = r.id AND x.status = 'running' ORDER BY x.startedAt DESC LIMIT 1) AS runId
           FROM routines r JOIN user_apps a ON a.id = r.appId WHERE r.lastRunStatus = 'running'`
      )
      .all() as typeof rows
  } catch {
    return [] // no apps yet
  }
  const out: (CutRun & { id: string })[] = []
  for (const r of rows) {
    const slot = parseSchedule(r.schedule)
    const told = slot && r.runId ? toldJob(db, r.chatId, r.lastRunAt) : undefined
    if (!slot || !told) continue
    if (r.nextRunAt <= r.lastRunAt) db.prepare('UPDATE routines SET nextRunAt = ? WHERE id = ?').run(nextSlot(slot, r.lastRunAt), r.id)
    const answer = answerTo(db, r.chatId, told)
    out.push({ id: r.id, runId: r.runId, ...(answer ? { answer } : {}) })
  }
  return out
}

/**
 * The job a chat was given last, when its agent has shown no sign of it: a quit right after the start
 * can come before the agent has read it. "Continue from where you stopped" alone would lose it.
 * Not when the person has switched it off since, or the app is gone.
 */
export function unreadJob(db: Db, chatId: string): string {
  try {
    const on = db.prepare('SELECT 1 FROM routines r JOIN user_apps a ON a.id = r.appId WHERE a.chatId = ? AND r.enabled = 1').get(chatId)
    if (!on) return ''
    const last = db.prepare("SELECT MAX(seq) AS seq FROM chat_events WHERE chatId = ? AND kind = 'user'").get(chatId) as { seq: number | null }
    const told = toldJob(db, chatId, 0)
    if (!told || told.seq !== last.seq) return ''
    const sign = db
      .prepare("SELECT 1 FROM chat_events WHERE chatId = ? AND seq > ? AND kind IN ('assistant', 'thinking', 'tool', 'tool_result', 'diff', 'file') LIMIT 1")
      .get(chatId, told.seq)
    return sign ? '' : `\n\nYou may never have read the last message here. Unless its job is already done, do it now, once:\n${told.text}`
  } catch {
    return ''
  }
}

export interface OwnDeps {
  app: (id: string) => (Which & { chatId: string }) | undefined
  working: (chatId: string) => boolean
  waits: (chatId: string) => string | null
  send: (chatId: string, text: string) => Promise<{ ok: true } | { ok: false; error: string }>
  /** It has a new job: what an earlier one used up of its restarts (restart-resume.ts) no longer counts. */
  given: (chatId: string) => void
  /** The agent's newest words, with when they came. */
  latest: (chatId: string) => { text: string; at: number } | undefined
  now: () => number
  sleep: (ms: number) => Promise<void>
}
export type OwnRun = { status: 'ok' | 'error' | 'skipped'; summary: string; again?: number; gone?: true; changed?: true }

/** Set by user-apps.ts, read by routines.ts: how an app's agent is given its job. Here, so neither has to load the other. */
type AppJob = (r: Pick<Routine, 'prompt' | 'nextRunAt'> & { appId: string; schedule: string }, goOn?: CutRun) => Promise<OwnRun>
let appJob: AppJob | undefined
export function setAppJob(f: AppJob): void {
  appJob = f
}
/** Inbox reads mail by itself with its own reader (main/inbox/): the chat's agent, which has tools, is never told. */
let inboxJob: ((appId: string) => Promise<OwnRun>) | undefined
export function setInboxJob(f: (appId: string) => Promise<OwnRun>): void {
  inboxJob = f
}
export const appJobRunner = (): AppJob | undefined => appJob

const HOUR = 3_600_000
/**
 * One run: say it in the app's chat, wait for the answer. Skipped, it is tried again within the hour.
 * `goOn`: it was said before Superagent closed (`startedJobs`), so only wait; it is never said twice.
 */
export async function runOwnJob(
  r: Pick<Routine, 'prompt' | 'nextRunAt'> & { appId: string; schedule: string },
  d: OwnDeps,
  goOn?: CutRun
): Promise<OwnRun> {
  const a = d.app(r.appId)
  const slot = parseSchedule(r.schedule)
  if (!a || a.origin !== 'ours' || !slot) return { status: 'skipped', summary: 'The agent is gone.', gone: true }
  const c = CATALOG.find((x) => x.id === a.catalogId)
  const job = ownJob(a)
  if (!c || !job) return { status: 'skipped', summary: 'The agent is gone.', gone: true }
  if (!goOn && job !== r.prompt) return { status: 'skipped', summary: OWN_JOB_CHANGED, changed: true }
  if (isInboxApp(a)) return inboxJob ? inboxJob(r.appId) : { status: 'skipped', summary: 'Inbox is not ready yet.' }
  const start = d.now()
  // Its answer from before the quit counts only once nothing more comes.
  if (goOn) return hear(a.chatId, start, d, goOn.answer ? { status: 'ok', summary: goOn.answer } : { status: 'error', summary: OWN_CUT })
  if (d.working(a.chatId)) return { status: 'skipped', summary: 'Its agent was busy. It tries again soon.', again: start + HOUR / 4 }
  if (d.waits(a.chatId)) return { status: 'skipped', summary: 'It waits for your answer first.', again: start + HOUR }
  // Our name for it, not the app's own: an agent may rename its app, and these are not its words.
  // Late, it is for the day it was meant for; run by hand, for today.
  const sent = await d.send(a.chatId, ownWords(c.name, job, r.nextRunAt <= start ? lastSlot(slot, start) : start))
  if (!sent.ok) return { status: 'error', summary: `Its agent could not start: ${sent.error}` }
  // Once per job, never when it is carried on: one that keeps being cut off still comes to an end.
  d.given(a.chatId)
  return hear(a.chatId, start, d, { status: 'error', summary: 'Its agent stopped before it was done.' })
}

/** Wait for what the agent says from `start` on; `silent` when it says nothing. */
async function hear(chatId: string, start: number, d: OwnDeps, silent: OwnRun): Promise<OwnRun> {
  let quiet = 0
  while (d.now() - start < HOUR) {
    await d.sleep(2000)
    if (d.waits(chatId)) return { status: 'ok', summary: 'It needs you to go on.' }
    if (d.working(chatId)) {
      quiet = 0
      continue
    }
    const said = d.latest(chatId)
    if (said && said.at >= start) return { status: 'ok', summary: said.text }
    // Nothing said and nothing running: a moment for an agent that is still starting, no longer.
    if (++quiet > 45) return silent
  }
  return { status: 'ok', summary: 'Still at it after an hour.' }
}
