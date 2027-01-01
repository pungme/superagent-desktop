import type Database from 'better-sqlite3'
import { endHoursOf } from './key-hour'
import { dropSecureAsks } from './secure-ask'
import { isKnownIncognito } from './incognito-ids'
import { FIRST_TICKET, dedupeParagraphs, type ConductorRouting } from '../shared/conductor'
import { parseVerdict, type ReviewInfo } from '../shared/conductor-review'
import { handsOverFindings, SENT_BACK_WITHIN_MS } from '../shared/review-words'
import type { ReplyState } from '../shared/conductor-state'

export type StateBy = 'agent' | 'person' | 'conductor'
export interface SavedState {
  state: ReplyState
  why: string
  by: StateBy
  version: number
  /** A hand mark's one-line note, and when it was set (ms). Absent on a judged state. */
  note?: string
  at?: number
}

/**
 * Conductor's rows (plan: .superagent/cto-mode/plan.md). A project's Main chat is
 * `workspaces.conductorChatId`; its workers are the project's chats whose `conductorParentId`
 * points at it, each with a per-project ticket number that stays with it when it is
 * disconnected and connected again, or closed and reopened.
 *
 * Plain functions over a database handle, so they run against an in-memory one in tests.
 */
export interface ConductorInfo {
  workspaceId: string
  chatId: string
  routing: ConductorRouting
  nextTicket: number
}

export interface SessionRow {
  chatId: string
  title: string
  ticket: number | null
  summary: string
  closedAt: number | null
  updatedAt: number
  parentId: string | null
  /** Conductor keeps it going: switched off for this session. */
  keepOff: boolean
  /** How many times Conductor sent it on by itself, all told. */
  nudges: number
  /** When it last did (ms); null for nudges counted before this was kept. */
  nudgedAt: number | null
  /** Why Conductor stopped pushing it or left it to the person, until it works again. */
  keepNote: string
  /** Its independent review, when it has had one. */
  review: ReviewInfo | null
  /** Set on a reviewer's own row: the author's chat id, or 'main' for a check of the combined result. */
  reviewOf: string | null
  /** Where it stood when its last turn ended, or as marked; null when never judged. */
  saved: SavedState | null
  /** The topic icon the Conductor set for it; null when it is guessed. */
  icon: string | null
  /** "Keep going until done" is on (shared/keep-until-done.ts). */
  keepUntilDone: boolean
  /** Continues sent in the run so far. */
  keepRunCount: number
  /** Why the run stopped (a ceiling, a stop), until the person writes again. */
  keepRunNote: string
}

type Db = Database.Database

export function getConductor(db: Db, workspaceId: string): ConductorInfo | null {
  const r = db
    .prepare(
      'SELECT id, conductorChatId, conductorRouting, conductorNextTicket FROM workspaces WHERE id = ?'
    )
    .get(workspaceId) as
    | {
        id: string
        conductorChatId: string | null
        conductorRouting: string
        conductorNextTicket: number
      }
    | undefined
  if (!r?.conductorChatId) return null
  return {
    workspaceId: r.id,
    chatId: r.conductorChatId,
    routing: r.conductorRouting === 'auto' ? 'auto' : 'confirm',
    nextTicket: r.conductorNextTicket || FIRST_TICKET
  }
}

/** The Conductor a chat is the Main of, or null for any other chat. */
export function conductorOfMain(db: Db, chatId: string): ConductorInfo | null {
  const r = db.prepare('SELECT id FROM workspaces WHERE conductorChatId = ?').get(chatId) as
    { id: string } | undefined
  return r ? getConductor(db, r.id) : null
}

/** The Conductor a worker chat belongs to, or null when it is not connected to one. */
export function conductorOfWorker(db: Db, chatId: string): ConductorInfo | null {
  const r = db
    .prepare('SELECT workspaceId, conductorParentId FROM chats WHERE id = ?')
    .get(chatId) as { workspaceId: string; conductorParentId: string | null } | undefined
  if (!r?.conductorParentId) return null
  const c = getConductor(db, r.workspaceId)
  return c && c.chatId === r.conductorParentId ? c : null
}

/** Take the next ticket number of a project. */
export function nextTicket(db: Db, workspaceId: string): number {
  return db.transaction((): number => {
    const r = db
      .prepare('SELECT conductorNextTicket AS n FROM workspaces WHERE id = ?')
      .get(workspaceId) as { n: number } | undefined
    const n = r?.n || FIRST_TICKET
    db.prepare('UPDATE workspaces SET conductorNextTicket = ? WHERE id = ?').run(n + 1, workspaceId)
    return n
  })()
}

/**
 * Turn Conductor on for a project: make (or keep) its Main chat and, when asked, connect
 * existing chats under it. `makeMain` creates the Main chat; it is not called when the project
 * already has one.
 */
export function enableConductor(
  db: Db,
  workspaceId: string,
  opts: { adoptChatIds?: string[]; makeMain: () => string }
): ConductorInfo {
  const existing = getConductor(db, workspaceId)
  if (existing) return existing
  db.transaction(() => {
    const main = opts.makeMain()
    db.prepare('UPDATE chats SET title = COALESCE(title, ?) WHERE id = ?').run('Main', main)
    db.prepare('UPDATE workspaces SET conductorChatId = ? WHERE id = ?').run(main, workspaceId)
  })()
  for (const id of opts.adoptChatIds ?? []) connectChat(db, workspaceId, id)
  return getConductor(db, workspaceId)!
}

/**
 * What removing a project's Conductor changed, so Undo can put it back exactly: its Main chat (and
 * that chat's title, renamed so its history reads as an earlier Conductor in the project's list),
 * and every agent that was connected to it.
 */
export interface RemovedConductor {
  workspaceId: string
  mainChatId: string
  mainTitle: string | null
  /** Every chat that was connected to Main, open and closed. */
  agentIds: string[]
  at: number
}

/**
 * Remove a project's Conductor: the project no longer has a Main, and its agents are let go (each
 * stays a chat of the project and keeps its ticket and its closed mark, exactly as a disconnect).
 * The Main chat itself stays, renamed (`mainTitle`), so its history is one click away in the
 * project's chat list. Nothing is deleted. Returns what Undo needs, or null when there is none.
 */
export function removeConductor(
  db: Db,
  workspaceId: string,
  opts: { now?: number; renameMainTo?: string } = {}
): RemovedConductor | null {
  const c = getConductor(db, workspaceId)
  if (!c) return null
  const agentIds = (
    db
      .prepare('SELECT id FROM chats WHERE workspaceId = ? AND conductorParentId = ?')
      .all(workspaceId, c.chatId) as { id: string }[]
  ).map((r) => r.id)
  const mainTitle =
    (db.prepare('SELECT title FROM chats WHERE id = ?').get(c.chatId) as
      | { title: string | null }
      | undefined)?.title ?? null
  db.transaction(() => {
    db.prepare('UPDATE workspaces SET conductorChatId = NULL WHERE id = ?').run(workspaceId)
    db.prepare(
      'UPDATE chats SET conductorParentId = NULL WHERE workspaceId = ? AND conductorParentId = ?'
    ).run(workspaceId, c.chatId)
    if (opts.renameMainTo)
      db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(opts.renameMainTo, c.chatId)
  })()
  return {
    workspaceId,
    mainChatId: c.chatId,
    mainTitle,
    agentIds,
    at: opts.now ?? Date.now()
  }
}

/**
 * Undo a removal: the same Main, its title, and its agents connected again. Refused (false) when the
 * project has a Conductor again by now or the Main chat is gone. An agent connected elsewhere since,
 * or deleted, is skipped.
 */
export function restoreConductor(db: Db, r: RemovedConductor): boolean {
  if (getConductor(db, r.workspaceId)) return false
  const main = db.prepare('SELECT workspaceId FROM chats WHERE id = ?').get(r.mainChatId) as
    | { workspaceId: string }
    | undefined
  if (!main || main.workspaceId !== r.workspaceId) return false
  db.transaction(() => {
    db.prepare('UPDATE workspaces SET conductorChatId = ? WHERE id = ?').run(
      r.mainChatId,
      r.workspaceId
    )
    db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(r.mainTitle, r.mainChatId)
    const back = db.prepare(
      'UPDATE chats SET conductorParentId = ? WHERE id = ? AND workspaceId = ? AND conductorParentId IS NULL'
    )
    for (const id of r.agentIds) back.run(r.mainChatId, id, r.workspaceId)
  })()
  return true
}

export function listSessions(
  db: Db,
  workspaceId: string,
  opts: { includeClosed?: boolean } = {}
): SessionRow[] {
  const c = getConductor(db, workspaceId)
  if (!c) return []
  const rows = db
    .prepare(
      `SELECT id, title, ticketNumber, conductorSummary, conductorClosedAt, updatedAt, conductorParentId,
              conductorKeepOff, conductorNudges, conductorNudgedAt, conductorKeepNote, conductorReview, conductorReviewOf,
              conductorState, conductorStateWhy, conductorStateBy, conductorStateVersion, conductorStateNote, conductorStateAt, conductorIcon,
              keepUntilDone, keepRunCount, keepRunNote
       FROM chats WHERE workspaceId = ? AND conductorParentId = ?
       ORDER BY ticketNumber, updatedAt`
    )
    .all(workspaceId, c.chatId) as {
    id: string
    title: string | null
    ticketNumber: number | null
    conductorSummary: string | null
    conductorClosedAt: number | null
    updatedAt: number
    conductorParentId: string | null
    conductorKeepOff: number | null
    conductorNudges: number | null
    conductorNudgedAt?: number | null
    conductorKeepNote: string | null
    conductorReview: string | null
    conductorReviewOf: string | null
    conductorState: string | null
    conductorStateWhy: string | null
    conductorStateBy: string | null
    conductorStateVersion: number | null
    conductorStateNote?: string | null
    conductorStateAt?: number | null
    conductorIcon: string | null
    keepUntilDone?: number | null
    keepRunCount?: number | null
    keepRunNote?: string | null
  }[]
  return rows
    .filter((r) => opts.includeClosed || r.conductorClosedAt == null)
    .map((r) => ({
      chatId: r.id,
      title: r.title ?? '',
      ticket: r.ticketNumber,
      summary: dedupeParagraphs(r.conductorSummary ?? ''),
      closedAt: r.conductorClosedAt,
      updatedAt: r.updatedAt,
      parentId: r.conductorParentId,
      keepOff: !!r.conductorKeepOff,
      nudges: r.conductorNudges ?? 0,
      nudgedAt: r.conductorNudgedAt ?? null,
      keepNote: r.conductorKeepNote ?? '',
      review: parseReview(r.conductorReview),
      reviewOf: r.conductorReviewOf ?? null,
      saved: parseSaved(r),
      icon: r.conductorIcon || null,
      keepUntilDone: !!r.keepUntilDone,
      keepRunCount: r.keepRunCount ?? 0,
      keepRunNote: r.keepRunNote ?? ''
    }))
}

/** Chats of the project that are not Main and not connected to it. */
export function listUnlinked(db: Db, workspaceId: string): { chatId: string; title: string }[] {
  const c = getConductor(db, workspaceId)
  if (!c) return []
  return (
    db
      .prepare(
        `SELECT id, title FROM chats
         WHERE workspaceId = ? AND id <> ? AND conductorParentId IS NULL AND incognito = 0
         ORDER BY updatedAt DESC`
      )
      .all(workspaceId, c.chatId) as { id: string; title: string | null }[]
  ).map((r) => ({ chatId: r.id, title: r.title ?? '' }))
}

/** Put a chat of this project under its Main. Returns its ticket, or null if it cannot be. */
export function connectChat(db: Db, workspaceId: string, chatId: string): number | null {
  const c = getConductor(db, workspaceId)
  // An agent's name, task and summary are kept in the project's memory: never an incognito chat's.
  if (!c || chatId === c.chatId || isKnownIncognito(chatId)) return null
  const chat = db
    .prepare('SELECT workspaceId, ticketNumber FROM chats WHERE id = ?')
    .get(chatId) as { workspaceId: string; ticketNumber: number | null } | undefined
  if (!chat || chat.workspaceId !== workspaceId) return null
  const ticket = chat.ticketNumber ?? nextTicket(db, workspaceId)
  db.prepare(
    'UPDATE chats SET conductorParentId = ?, ticketNumber = ?, conductorClosedAt = NULL WHERE id = ?'
  ).run(c.chatId, ticket, chatId)
  return ticket
}

/** Let a chat go: it stays a chat of the project, and keeps its ticket for a later connect. */
export function disconnectChat(db: Db, chatId: string): boolean {
  return (
    db.prepare('UPDATE chats SET conductorParentId = NULL WHERE id = ?').run(chatId).changes > 0
  )
}

export function closeSession(db: Db, chatId: string, now = Date.now()): boolean {
  endHoursOf(chatId)
  dropSecureAsks(chatId)
  return (
    db
      .prepare(
        'UPDATE chats SET conductorClosedAt = ? WHERE id = ? AND conductorParentId IS NOT NULL'
      )
      .run(now, chatId).changes > 0
  )
}

/** The person looked at this chat (ms). Only ever moves forward. */
export function markSeen(db: Db, chatId: string, at = Date.now()): void {
  db.prepare(
    'UPDATE chats SET conductorSeenAt = ? WHERE id = ? AND (conductorSeenAt IS NULL OR conductorSeenAt < ?)'
  ).run(at, chatId, at)
}

/** When the person last looked at this chat, or null. */
export function seenAtOf(db: Db, chatId: string): number | null {
  const r = db.prepare('SELECT conductorSeenAt AS t FROM chats WHERE id = ?').get(chatId) as
    | { t: number | null }
    | undefined
  return r?.t ?? null
}

export function reopenSession(db: Db, chatId: string): boolean {
  return (
    db
      .prepare(
        'UPDATE chats SET conductorClosedAt = NULL WHERE id = ? AND conductorParentId IS NOT NULL'
      )
      .run(chatId).changes > 0
  )
}

export function setRouting(db: Db, workspaceId: string, mode: ConductorRouting): boolean {
  return (
    db
      .prepare(
        'UPDATE workspaces SET conductorRouting = ? WHERE id = ? AND conductorChatId IS NOT NULL'
      )
      .run(mode === 'auto' ? 'auto' : 'confirm', workspaceId).changes > 0
  )
}

export function setSummary(db: Db, chatId: string, summary: string): void {
  db.prepare('UPDATE chats SET conductorSummary = ? WHERE id = ?').run(
    dedupeParagraphs(summary).slice(0, 400),
    chatId
  )
}

/** Per-session switch for Conductor keeping it going. Returns false for a chat that is not a session. */
export function setKeepOff(db: Db, chatId: string, off: boolean): boolean {
  return (
    db
      .prepare(
        "UPDATE chats SET conductorKeepOff = ?, conductorKeepNote = '' WHERE id = ? AND conductorParentId IS NOT NULL"
      )
      .run(off ? 1 : 0, chatId).changes > 0
  )
}

/**
 * "Keep going until done": the switch on a chat (a new run starts when it goes on). Returns false
 * for a chat that does not exist. `at` null: on, with no run until the person writes next.
 */
export function setKeepUntilDone(db: Db, chatId: string, on: boolean, at: number | null = Date.now()): boolean {
  return (
    db
      .prepare(
        "UPDATE chats SET keepUntilDone = ?, keepRunCount = 0, keepRunStartedAt = ?, keepRunNote = '' WHERE id = ?"
      )
      .run(on ? 1 : 0, on ? at : null, chatId).changes > 0
  )
}

export interface KeepRunRow {
  on: boolean
  count: number
  startedAt: number | null
  note: string
}

export function keepRunOf(db: Db, chatId: string): KeepRunRow | null {
  const r = db
    .prepare('SELECT keepUntilDone, keepRunCount, keepRunStartedAt, keepRunNote FROM chats WHERE id = ?')
    .get(chatId) as
    | { keepUntilDone: number; keepRunCount: number; keepRunStartedAt: number | null; keepRunNote: string | null }
    | undefined
  return r
    ? { on: !!r.keepUntilDone, count: r.keepRunCount ?? 0, startedAt: r.keepRunStartedAt, note: r.keepRunNote ?? '' }
    : null
}

/** One more continue in the run. */
export function bumpKeepRun(db: Db, chatId: string): void {
  db.prepare('UPDATE chats SET keepRunCount = COALESCE(keepRunCount, 0) + 1 WHERE id = ?').run(chatId)
}

/** Why the run stopped (empty clears it). */
export function setKeepRunNote(db: Db, chatId: string, note: string): void {
  db.prepare('UPDATE chats SET keepRunNote = ? WHERE id = ?').run(note, chatId)
}

/** The person wrote: a new request, a new run (count, clock and note start over). */
export function restartKeepRun(db: Db, chatId: string, at = Date.now()): void {
  db.prepare(
    "UPDATE chats SET keepRunCount = 0, keepRunStartedAt = ?, keepRunNote = '' WHERE id = ? AND keepUntilDone = 1"
  ).run(at, chatId)
}

/** Every chat with the switch on (the restart sweep). */
export function keepUntilDoneChats(db: Db): string[] {
  return (db.prepare('SELECT id FROM chats WHERE keepUntilDone = 1').all() as { id: string }[]).map((r) => r.id)
}

/** Count one more nudge and clear any old note. */
export function bumpNudges(db: Db, chatId: string, at = Date.now()): void {
  db.prepare(
    "UPDATE chats SET conductorNudges = COALESCE(conductorNudges, 0) + 1, conductorNudgedAt = ?, conductorKeepNote = '' WHERE id = ?"
  ).run(at, chatId)
}

export function setKeepNote(db: Db, chatId: string, note: string): void {
  db.prepare('UPDATE chats SET conductorKeepNote = ? WHERE id = ?').run(note.slice(0, 300), chatId)
}

const REPLY_STATES = ['needs-you', 'waiting', 'ready', 'idle', 'done', 'later']
function parseSaved(r: {
  conductorState: string | null
  conductorStateWhy: string | null
  conductorStateBy: string | null
  conductorStateVersion: number | null
  conductorStateNote?: string | null
  conductorStateAt?: number | null
}): SavedState | null {
  if (!r.conductorState || !REPLY_STATES.includes(r.conductorState)) return null
  const by = r.conductorStateBy
  return {
    state: r.conductorState as ReplyState,
    why: r.conductorStateWhy ?? '',
    by: by === 'person' || by === 'conductor' ? by : 'agent',
    version: r.conductorStateVersion ?? 0,
    ...(by === 'person' || by === 'conductor'
      ? {
          ...(r.conductorStateNote ? { note: r.conductorStateNote } : {}),
          ...(r.conductorStateAt ? { at: r.conductorStateAt } : {})
        }
      : {})
  }
}

/** Save where an agent stands: judged from its reply (`agent`), or marked by the person / Conductor. */
export function setState(
  db: Db,
  chatId: string,
  s: { state: ReplyState; why: string; by: StateBy; version: number; note?: string; at?: number }
): void {
  const hand = s.by !== 'agent'
  db.prepare(
    'UPDATE chats SET conductorState = ?, conductorStateWhy = ?, conductorStateBy = ?, conductorStateVersion = ?, conductorStateNote = ?, conductorStateAt = ? WHERE id = ?'
  ).run(
    s.state,
    s.why.slice(0, 200),
    s.by,
    s.version,
    hand ? (s.note?.trim().slice(0, 140) ?? '') : '',
    hand ? (s.at ?? Date.now()) : null,
    chatId
  )
}

/** Put back exactly what `saved` held before (undo, or a new note beside the same mark); null = never judged. */
export function restoreSaved(db: Db, chatId: string, s: SavedState | null): void {
  db.prepare(
    'UPDATE chats SET conductorState = ?, conductorStateWhy = ?, conductorStateBy = ?, conductorStateVersion = ?, conductorStateNote = ?, conductorStateAt = ? WHERE id = ? AND conductorParentId IS NOT NULL'
  ).run(s?.state ?? null, s?.why ?? null, s?.by ?? null, s?.version ?? null, s?.note ?? '', s?.at ?? null, chatId)
}

/** The hand mark a chat carries now (person or Conductor), or null: judged states are not marks. */
export function getHandMark(db: Db, chatId: string): SavedState | null {
  const r = db
    .prepare(
      'SELECT conductorState, conductorStateWhy, conductorStateBy, conductorStateVersion, conductorStateNote, conductorStateAt FROM chats WHERE id = ?'
    )
    .get(chatId) as Parameters<typeof parseSaved>[0] | undefined
  const sv = r ? parseSaved(r) : null
  return sv && sv.by !== 'agent' ? sv : null
}

/** Its next turn starts: a mark and Conductor's note no longer hold (the turn end judges again). */
export function clearMarks(db: Db, chatId: string): void {
  db.prepare(
    "UPDATE chats SET conductorKeepNote = '', conductorStateNote = CASE WHEN conductorStateBy IN ('person', 'conductor') THEN '' ELSE conductorStateNote END, conductorStateAt = CASE WHEN conductorStateBy IN ('person', 'conductor') THEN NULL ELSE conductorStateAt END, conductorStateBy = CASE WHEN conductorStateBy IN ('person', 'conductor') THEN 'agent' ELSE conductorStateBy END, conductorState = CASE WHEN conductorStateBy IN ('person', 'conductor') THEN 'idle' ELSE conductorState END WHERE id = ? AND conductorParentId IS NOT NULL"
  ).run(chatId)
}

function parseReview(raw: string | null): ReviewInfo | null {
  if (!raw) return null
  try {
    const r = JSON.parse(raw) as ReviewInfo
    return r && typeof r.state === 'string' ? r : null
  } catch {
    return null
  }
}

/** Keep (or clear, with null) the review of a piece of work on its row. */
export function setReview(db: Db, chatId: string, review: ReviewInfo | null): void {
  db.prepare('UPDATE chats SET conductorReview = ? WHERE id = ?').run(
    review ? JSON.stringify(review) : null,
    chatId
  )
}

export function getReview(db: Db, chatId: string): ReviewInfo | null {
  const r = db.prepare('SELECT conductorReview FROM chats WHERE id = ?').get(chatId) as
    { conductorReview: string | null } | undefined
  return parseReview(r?.conductorReview ?? null)
}

/** Mark a chat as a reviewer of `target` (an author's chat id, or 'main'). */
export function setReviewOf(db: Db, chatId: string, target: string | null): void {
  db.prepare('UPDATE chats SET conductorReviewOf = ? WHERE id = ?').run(target, chatId)
}

/** When a reviewer first (or last) gave a failed verdict; null when it gave none. */
export function failedVerdictAt(db: Db, reviewer: string, which: 'first' | 'last' = 'first'): number | null {
  return failedVerdict(db, reviewer, which)?.ts ?? null
}

/** That failed verdict's whole report. */
export function failedVerdict(
  db: Db,
  reviewer: string,
  which: 'first' | 'last' = 'last'
): { ts: number; text: string } | null {
  const said = db
    .prepare(
      "SELECT ts, data FROM chat_events WHERE chatId = ? AND kind = 'assistant' AND data LIKE '%VERDICT%' ORDER BY seq"
    )
    .all(reviewer) as { ts: number; data: string }[]
  if (which === 'last') said.reverse()
  const hit = said.find((r) => parseVerdict(eventText(r.data))?.verdict === 'fail')
  return hit ? { ts: hit.ts, text: eventText(hit.data) } : null
}

/** When the Conductor last handed this review's findings to the author after `since`; null when it did not. */
export function findingsSentAt(db: Db, author: string, ticket: number | null, since: number): number | null {
  const got = db
    .prepare("SELECT ts, data FROM chat_events WHERE chatId = ? AND kind = 'user' AND ts >= ? ORDER BY seq DESC LIMIT 200")
    .all(author, since) as { ts: number; data: string }[]
  return (
    got.find((r) => {
      const e = eventOf(r.data)
      return e.via === 'conductor' && handsOverFindings(e.text ?? '', ticket)
    })?.ts ?? null
  )
}

/** What the Conductor wrote to an agent from `since` on, oldest first. */
export function conductorWrote(db: Db, chatId: string, since: number, limit: number): { ts: number; text: string }[] {
  return (
    db
      .prepare("SELECT ts, data FROM chat_events WHERE chatId = ? AND kind = 'user' AND ts >= ? ORDER BY seq LIMIT 60")
      .all(chatId, since) as { ts: number; data: string }[]
  )
    .map((r) => ({ ts: r.ts, ...eventOf(r.data) }))
    .filter((e) => e.via === 'conductor')
    .slice(0, limit)
    .map((e) => ({ ts: e.ts, text: e.text ?? '' }))
}

/** When a chat's last event was kept; null when it has none. */
export function lastEventAt(db: Db, chatId: string): number | null {
  const r = db.prepare('SELECT ts FROM chat_events WHERE chatId = ? ORDER BY seq DESC LIMIT 1').get(chatId) as { ts: number } | undefined
  return r?.ts ?? null
}

/** When a chat's first message was kept; null when it has none. */
export function firstEventAt(db: Db, chatId: string): number | null {
  const r = db.prepare('SELECT ts FROM chat_events WHERE chatId = ? ORDER BY seq LIMIT 1').get(chatId) as
    { ts: number } | undefined
  return r?.ts ?? null
}

/** A reviewer's whole brief: the first message it got, or ''. */
export function reviewerBriefText(db: Db, chatId: string): string {
  const r = db
    .prepare("SELECT data FROM chat_events WHERE chatId = ? AND kind = 'user' ORDER BY seq LIMIT 1")
    .get(chatId) as { data: string } | undefined
  return r ? eventText(r.data) : ''
}

/**
 * Whether the Conductor handed a reviewer's findings to the author after its failed verdict: read from
 * what is already kept (the reviewer's reply and the messages the author got, with their times).
 */
export function findingsSentTo(db: Db, reviewer: string, author: string, ticket: number | null): boolean {
  const at = failedVerdictAt(db, reviewer)
  if (at == null) return false
  const got = db
    .prepare(
      "SELECT data FROM chat_events WHERE chatId = ? AND kind = 'user' AND ts >= ? AND ts < ? ORDER BY seq"
    )
    .all(author, at, at + SENT_BACK_WITHIN_MS) as { data: string }[]
  return got.some((r) => {
    const e = eventOf(r.data)
    return e.via === 'conductor' && handsOverFindings(e.text ?? '', ticket)
  })
}

function eventOf(data: string): { text?: string; via?: string } {
  try {
    return (JSON.parse(data) as { text?: string; via?: string }) ?? {}
  } catch {
    return {} // a row that does not read
  }
}
const eventText = (data: string): string => String(eventOf(data).text ?? '')

export function reviewOfChat(db: Db, chatId: string): string | null {
  const r = db.prepare('SELECT conductorReviewOf FROM chats WHERE id = ?').get(chatId) as
    { conductorReviewOf: string | null } | undefined
  return r?.conductorReviewOf ?? null
}

/** Which session a "#101" or a chat id means, among a project's sessions. */
export function findSession(
  db: Db,
  workspaceId: string,
  ref: { ticket?: number; chatId?: string }
): SessionRow | undefined {
  return listSessions(db, workspaceId, { includeClosed: true }).find((s) =>
    ref.chatId ? s.chatId === ref.chatId : ref.ticket != null && s.ticket === ref.ticket
  )
}

/** Which chats are a Main or a numbered session, for clients that only see the chat list (the phone). */
export function conductorMarks(
  db: Db
): Map<string, { conductor: 'main' | 'session'; ticket?: number; closed?: boolean }> {
  const out = new Map<
    string,
    { conductor: 'main' | 'session'; ticket?: number; closed?: boolean }
  >()
  const mains = db
    .prepare('SELECT conductorChatId AS id FROM workspaces WHERE conductorChatId IS NOT NULL')
    .all() as { id: string }[]
  for (const m of mains) out.set(m.id, { conductor: 'main' })
  const rows = db
    .prepare(
      'SELECT id, ticketNumber, conductorClosedAt FROM chats WHERE conductorParentId IS NOT NULL'
    )
    .all() as { id: string; ticketNumber: number | null; conductorClosedAt: number | null }[]
  for (const r of rows)
    out.set(r.id, {
      conductor: 'session',
      ...(r.ticketNumber != null ? { ticket: r.ticketNumber } : {}),
      ...(r.conductorClosedAt != null ? { closed: true } : {})
    })
  return out
}

/**
 * Main's memory: what the Conductor keeps across turns, compactions and restarts, per project.
 * One row per key, so remembering the same thing again updates it instead of piling up copies.
 * Kinds: decision, fact, preference, structure (data shapes, schemas, where things live), plan,
 * history (what a closed session did; written by Superagent itself).
 */
export const MEMORY_KINDS = [
  'decision',
  'fact',
  'preference',
  'structure',
  'plan',
  'history',
  'promise'
] as const
export type MemoryKind = (typeof MEMORY_KINDS)[number]
export interface MemoryEntry {
  key: string
  kind: MemoryKind
  text: string
  updatedAt: number
}

function ensureMemory(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS conductor_memory (
    workspaceId TEXT NOT NULL,
    key TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    updatedAt INTEGER NOT NULL,
    PRIMARY KEY (workspaceId, key)
  )`)
}

export function remember(
  db: Db,
  workspaceId: string,
  key: string,
  kind: MemoryKind,
  text: string,
  now = Date.now()
): void {
  ensureMemory(db)
  // "Sidebar" and "sidebar " are one topic: update the entry that is there, whatever its case.
  const clean = key.trim().slice(0, 120)
  const same = db
    .prepare('SELECT key FROM conductor_memory WHERE workspaceId = ? AND lower(key) = lower(?)')
    .get(workspaceId, clean) as { key: string } | undefined
  if (same) key = same.key
  db.prepare(
    `INSERT INTO conductor_memory (workspaceId, key, kind, text, updatedAt) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(workspaceId, key) DO UPDATE SET kind = excluded.kind, text = excluded.text, updatedAt = excluded.updatedAt`
  ).run(workspaceId, key.trim().slice(0, 120), kind, text.trim().slice(0, 8000), now)
}

export function forget(db: Db, workspaceId: string, key: string): boolean {
  ensureMemory(db)
  return (
    db
      .prepare('DELETE FROM conductor_memory WHERE workspaceId = ? AND lower(key) = lower(?)')
      .run(workspaceId, key.trim()).changes > 0
  )
}

/** Entries matching words in `query` (any of them, in key or text) and/or a kind; newest first. */
export function recall(
  db: Db,
  workspaceId: string,
  opts: { query?: string; kind?: MemoryKind; limit?: number } = {}
): MemoryEntry[] {
  ensureMemory(db)
  // The kind is asked for in the SQL: the sweeps want a few promises, not every saved text read.
  const rows = db
    .prepare(
      `SELECT key, kind, text, updatedAt FROM conductor_memory WHERE workspaceId = ?${opts.kind ? ' AND kind = ?' : ''} ORDER BY updatedAt DESC`
    )
    .all(...(opts.kind ? [workspaceId, opts.kind] : [workspaceId])) as MemoryEntry[]
  const words = (opts.query ?? '')
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 1)
  const hit = rows.filter(
    (r) =>
      words.length === 0 ||
      words.some((w) => r.key.toLowerCase().includes(w) || r.text.toLowerCase().includes(w))
  )
  return hit.slice(0, opts.limit ?? 20)
}

/** The index Main sees every turn: each key and kind with the start of its text. */
export function memoryIndex(db: Db, workspaceId: string, max = 30): string {
  const rows = recall(db, workspaceId, { limit: max })
  if (!rows.length) return ''
  return rows
    .map((r) => `- [${r.kind}] ${r.key}: ${r.text.replace(/\s+/g, ' ').slice(0, 90)}`)
    .join('\n')
}

/** Set (or with null, clear back to the guess) the topic icon the Conductor chose for a session. */
export function setSessionIcon(db: Db, chatId: string, icon: string | null): void {
  db.prepare(
    'UPDATE chats SET conductorIcon = ? WHERE id = ? AND conductorParentId IS NOT NULL'
  ).run(icon, chatId)
}

/** Save that this finish's report is in the Conductor chat. */
export function setReported(db: Db, chatId: string, sig: string): void {
  db.prepare('UPDATE chats SET conductorReported = ? WHERE id = ?').run(sig, chatId)
}

export interface FinishedWorker {
  chatId: string
  workspaceId: string
  mainChatId: string
  title: string
  ticket: number | null
  kind: 'done' | 'needs-you'
  reported: string | null
}

/**
 * Every open agent of every Conductor project that stands at Done or needs the person by its own
 * judgement (not a hand mark, not a reviewer), with the finish last reported for it.
 */
export function finishedWorkers(db: Db): FinishedWorker[] {
  const out: FinishedWorker[] = []
  const ws = db
    .prepare('SELECT id, conductorChatId FROM workspaces WHERE conductorChatId IS NOT NULL')
    .all() as { id: string; conductorChatId: string }[]
  for (const w of ws) {
    const reported = new Map(
      (
        db
          .prepare('SELECT id, conductorReported FROM chats WHERE workspaceId = ? AND conductorParentId = ?')
          .all(w.id, w.conductorChatId) as { id: string; conductorReported: string | null }[]
      ).map((r) => [r.id, r.conductorReported])
    )
    for (const r of listSessions(db, w.id)) {
      if (r.reviewOf || !r.saved || r.saved.by !== 'agent') continue
      const st = r.saved.state
      const kind =
        st === 'done' || st === 'ready' || (st === 'waiting' && /^left open\b/.test(r.saved.why))
          ? 'done'
          : st === 'needs-you' || (st === 'waiting' && /\b(?:you|your|access)\b/i.test(r.saved.why))
            ? 'needs-you'
            : null
      if (!kind) continue
      out.push({
        chatId: r.chatId,
        workspaceId: w.id,
        mainChatId: w.conductorChatId,
        title: r.title,
        ticket: r.ticket,
        kind,
        reported: reported.get(r.chatId) ?? null
      })
    }
  }
  return out
}
