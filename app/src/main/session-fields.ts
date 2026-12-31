import type Database from 'better-sqlite3'
import type { ConductorSession } from '../shared/conductor'
import type { SessionRow } from './conductor-store'
import { IN_DECISION_CARD } from '../shared/decisions'

/**
 * Every datapoint of an agent's card in one table (2026-12-27, "conductor should be able to change any
 * datapoint in the agent session"): what it is, whether it can be changed, and through what. Two tools
 * stand on it (session-fields-tools.ts): look, and change or undo.
 *
 * - A field is changed only through the operation that already had the guards (`set` calls the
 *   conductor_* handler, or the store's own setter). Nothing here writes a fact: a verdict, a git count
 *   and a running turn say why they cannot be changed, and what does change them.
 * - Every change is kept with its old and new value. Undo puts back exactly what was there, and only
 *   while the field still is what the change made it.
 */
export type Value = string | number | boolean | null
type Db = Database.Database

export interface Target {
  row: SessionRow
  /** Its card as the person sees it. */
  card: ConductorSession
}

export interface Change {
  field: string
  value: Value
  expect?: Value
  note?: string
  why?: string
}

/** What an operation answered: done, or the reason it was refused. */
export interface Done {
  ok: boolean
  text: string
}

/**
 * The write itself. An operation that waits first (a list of models, a module) hands its write in here: it runs
 * only while everything is still as it was when the change was judged, else this throws and nothing is written.
 * The value right after it is what the record keeps, so a change somebody makes later is never put down as this one.
 */
export type Gate = <R>(write: () => R) => R

export interface Editable {
  /** What the value may be, for the list and for a refusal. */
  takes: string
  /** It steers the running agent, so a closed one is reopened first. */
  open?: boolean
  read: (t: Target) => Value
  /** The value as it will be stored, or why not. */
  parse: (v: Value, t: Target) => { ok: true; value: Value } | { ok: false; why: string }
  /** Why it is not to be changed right now (it runs, it is the person's). */
  held?: (t: Target, c: { value: Value; quote?: string }) => string | null
  set: (t: Target, c: Change & { quote?: string }, gate: Gate) => Promise<Done> | Done
  /** Everything undo needs, and what tells that nothing changed since. */
  snap: (t: Target) => unknown
  restore: (t: Target, was: unknown, gate: Gate) => Promise<Done> | Done
  /** How often it was set, for a value the chats table does not hold (`COUNTED`). */
  sets?: (t: Target) => number
}

export interface Fixed {
  read?: (t: Target) => Value | undefined
  /** Why it cannot be changed, and what does change it. */
  why: string
}

const YES = /^(?:true|yes|on)$/i
const NO = /^(?:false|no|off)$/i

export const flag = (v: Value): { ok: true; value: Value } | { ok: false; why: string } =>
  typeof v === 'boolean'
    ? { ok: true, value: v }
    : typeof v === 'string' && (YES.test(v.trim()) || NO.test(v.trim()))
      ? { ok: true, value: YES.test(v.trim()) }
      : { ok: false, why: 'it is true or false' }

export const text =
  (max: number) =>
  (v: Value): { ok: true; value: Value } | { ok: false; why: string } => {
    const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
    if (!s) return { ok: false, why: 'it takes a text that is not empty' }
    return s.length <= max
      ? { ok: true, value: s }
      : { ok: false, why: `it is ${s.length} characters, at most ${max} fit` }
  }

export const oneOf =
  (all: readonly string[]) =>
  (v: Value): { ok: true; value: Value } | { ok: false; why: string } => {
    const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
    return all.includes(s)
      ? { ok: true, value: s }
      : { ok: false, why: `it is one of: ${all.join(', ')}` }
  }

const GIT = "git's own count, read from its folder: it changes when commits or files do"
const RUN = 'it follows from what runs now'
const APP = 'Superagent keeps it'
const REVIEW =
  "a review's verdict and history are kept as they were given. Record what a check of its findings showed with conductor_check_review, or ask for a new review with conductor_review"
const ASK =
  `the agent's own question to the person. It ${IN_DECISION_CARD}. Send their answer, or yours when that is allowed, with conductor_answer_ask`

/** What the card shows and nobody edits, each with its reason. */
export const FIXED: Record<string, Fixed> = {
  number: {
    read: (t) => t.row.ticket,
    why: 'given once per project: messages, branches and records name the agent by it'
  },
  key: {
    read: (t) => t.card.key,
    why: 'read from the title or the brief: put the ticket key first in the title'
  },
  chat_id: { read: (t) => t.row.chatId, why: 'its identity' },
  closed: {
    read: (t) => t.row.closedAt != null,
    why: 'closing looks after unsaved and unmerged work: conductor_close_session, conductor_reopen_session'
  },
  deletes_at: {
    read: (t) => (t.card.deletesAt ? new Date(t.card.deletesAt).toISOString() : undefined),
    why: 'the clean-up counts from the day it closed; its rule is the person’s setting'
  },
  state_why: {
    read: (t) => t.card.stateWhy,
    why: 'it goes with the state: change state and give why'
  },
  state_by: { read: (t) => t.row.saved?.by, why: 'who set the state is recorded, not chosen' },
  check: { read: (t) => t.card.check, why: RUN },
  latest: {
    read: (t) => t.card.latest ?? t.card.preview,
    why: "the agent's own words; the line you write is summary"
  },
  messages: {
    read: (t) => t.card.messages,
    why: 'counted from its conversation, which nothing rewrites'
  },
  updated_at: { read: (t) => new Date(t.card.updatedAt).toISOString(), why: 'when it last worked' },
  running: {
    read: (t) => t.card.running?.map((r) => r.label).join(', '),
    why: `${RUN}: conductor_list_processes, conductor_stop_processes`
  },
  slot: {
    read: (t) => t.card.slot && `${t.card.slot.state}: ${t.card.slot.kind}`,
    why: `${RUN}: Superagent shares out the build slots`
  },
  held_start: {
    read: (t) => t.card.queuedWhy ?? t.card.queued,
    why: `${RUN}: conductor_start_held starts it`
  },
  progress: {
    read: (t) => t.card.progress?.pct,
    why: "worked out from the agent's own to-do list"
  },
  ask: { read: (t) => t.card.ask?.question, why: ASK },
  approval: {
    read: (t) => t.card.approval?.line ?? t.card.approval?.preview,
    why: 'only the person allows what an agent wants to run'
  },
  permissions: { why: "what an agent may do without asking is the person's setting" },
  branch: { read: (t) => t.card.branch, why: 'the branch its folder stands on in git' },
  unmerged: { read: (t) => t.card.unmerged, why: `${GIT}. conductor_merge_session lands it` },
  files: { read: (t) => t.card.files?.length, why: GIT },
  checks: {
    why: 'a build or test result is what the run gave: conductor_check runs it, conductor_verify looks'
  },
  review: { read: (t) => t.card.review?.state, why: REVIEW },
  review_check: { read: (t) => t.card.reviewCheck, why: REVIEW },
  review_sent_to: {
    read: (t) => t.card.sentBackTo,
    why: 'read from the messages the author got: conductor_send_to_session sends them'
  },
  nudges: { read: (t) => t.card.keptGoing, why: 'counted as they are sent' },
  keep_note: {
    read: (t) => t.card.keepNote || t.card.keepRunNote,
    why: `why Superagent stopped sending it on. ${APP}`
  },
  limit: {
    read: (t) => {
      const at = t.card.limitResumeAt ?? t.card.accountLimitedUntil
      return at ? new Date(at).toISOString() : t.card.stalledOnLimit
    },
    why: "the account's own limit: change account to move the agent off it"
  },
  sign_in: { read: (t) => t.card.signIn?.who, why: 'only the person signs in' },
  images: { read: (t) => t.card.images?.length, why: 'the pictures it showed in its conversation' },
  folder_gone: {
    read: (t) => t.card.folderGone,
    why: `${APP}: its next message makes the folder again`
  }
}

/**
 * Where each key of the card lives here. The compiler wants every key, so a new one on the card cannot
 * be forgotten; it is also how a caller's own spelling ("stateWhy") finds its field.
 */
export const CARD_KEYS: Record<keyof Required<ConductorSession>, string> = {
  chatId: 'chat_id',
  title: 'title',
  ticket: 'number',
  key: 'key',
  summary: 'summary',
  preview: 'latest',
  latest: 'latest',
  latestAt: 'latest',
  newInstruction: 'messages',
  status: 'state',
  state: 'state',
  stateWhy: 'state_why',
  hand: 'state_by',
  check: 'check',
  slot: 'slot',
  queued: 'held_start',
  queuedWhy: 'held_start',
  queuedShort: 'held_start',
  updatedAt: 'updated_at',
  signIn: 'sign_in',
  approval: 'approval',
  ask: 'ask',
  askImages: 'ask',
  askAt: 'ask',
  branch: 'branch',
  unmerged: 'unmerged',
  base: 'unmerged',
  baseAt: 'unmerged',
  unmergedApprox: 'unmerged',
  files: 'files',
  messages: 'messages',
  piled: 'messages',
  keptGoing: 'nudges',
  keptGoingAt: 'nudges',
  keepOff: 'auto_continue',
  keepUntilDone: 'keep_going_until_done',
  keepRunCount: 'nudges',
  keepRunNote: 'keep_note',
  sleeping: 'running',
  running: 'running',
  keepNote: 'keep_note',
  icon: 'icon',
  images: 'images',
  account: 'account',
  accountId: 'account',
  accountLimitedUntil: 'limit',
  stalledOnLimit: 'limit',
  limitResumeAt: 'limit',
  review: 'review',
  sentBackTo: 'review_sent_to',
  reviewCheck: 'review_check',
  removesInDays: 'deletes_at',
  deletesAt: 'deletes_at',
  keptReason: 'deletes_at',
  folderGone: 'folder_gone',
  progress: 'progress',
  group: 'group'
}
const OTHER_NAMES: Record<string, string> = {
  verdict: 'review',
  review_verdict: 'review',
  review_of: 'review',
  findings: 'review',
  note: 'state_note',
  tests: 'checks',
  build: 'checks',
  ci: 'checks',
  commits: 'unmerged',
  merged: 'unmerged',
  permission: 'permissions',
  auto_allow: 'permissions',
  todos: 'progress',
  images_shown: 'images',
  name: 'title',
  id: 'chat_id',
  closed_at: 'closed'
}

/** The field a name means, whatever way it is written. */
export function fieldName(asked: string, editable: Record<string, unknown>): string | null {
  const known = (n: string | undefined): string | null =>
    n && (Object.hasOwn(editable, n) || Object.hasOwn(FIXED, n)) ? n : null
  const a = asked.trim()
  const snake = a
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toLowerCase()
  return (
    known(snake) ??
    known(Object.hasOwn(CARD_KEYS, a) ? CARD_KEYS[a as keyof ConductorSession] : undefined) ??
    known(Object.hasOwn(OTHER_NAMES, snake) ? OTHER_NAMES[snake] : undefined)
  )
}

export const show = (v: Value | undefined): string =>
  v == null ? 'none' : typeof v === 'string' ? `"${v}"` : String(v)
const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

// ---- the record of changes ----

export interface Edit {
  id: number
  at: number
  field: string
  old: Value
  new: Value
  reason: string
  /** This one put back what that one had changed. */
  undoes: number | null
  undoneBy: number | null
}
interface EditRow {
  id: number
  chatId: string
  at: number
  field: string
  oldValue: string
  newValue: string
  before: string
  after: string
  reason: string
  undoes: number | null
}

/**
 * Every write to one of these counts, whoever makes it and the same value too (triggers): switched off, on and
 * off again by hand reads like the off a change left, and only the count tells. The state has its own time, the
 * account's file its own count (accounts.ts), and groups are counted where they change (`countSet`).
 */
const COUNTED: Record<string, string[]> = {
  title: ['title'],
  summary: ['conductorSummary'],
  icon: ['conductorIcon'],
  keep_going_until_done: ['keepUntilDone'],
  auto_continue: ['conductorKeepOff'],
  model: ['model'],
  pinned: ['pinned', 'pinnedAt'],
  favorite: ['favorite', 'favoriteAt', 'favoriteOff']
}
const countUp = (chatId: string, field: string): string =>
  `INSERT INTO session_field_sets (chatId, field, n) VALUES (${chatId}, ${field}, 1)
   ON CONFLICT (chatId, field) DO UPDATE SET n = n + 1`

/** A field kept outside the chats table was set for this agent. */
export function countSet(db: Db, chatId: string, field: string): void {
  log(db).prepare(countUp('?', '?')).run(chatId, field)
}

const setsOf = (db: Db, chatId: string, field: string): number =>
  (
    log(db)
      .prepare('SELECT n FROM session_field_sets WHERE chatId = ? AND field = ?')
      .get(chatId, field) as { n: number } | undefined
  )?.n ?? 0

const ready = new WeakSet<Db>()
function log(db: Db): Db {
  if (!ready.has(db)) {
    db.exec(
      `CREATE TABLE IF NOT EXISTS session_edits (
         id INTEGER PRIMARY KEY AUTOINCREMENT, chatId TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
         at INTEGER NOT NULL, field TEXT NOT NULL, oldValue TEXT NOT NULL, newValue TEXT NOT NULL,
         before TEXT NOT NULL, after TEXT NOT NULL, reason TEXT NOT NULL, undoes INTEGER);
       CREATE INDEX IF NOT EXISTS idx_session_edits_chat ON session_edits(chatId, id);
       CREATE TABLE IF NOT EXISTS session_field_sets (
         chatId TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, field TEXT NOT NULL, n INTEGER NOT NULL,
         PRIMARY KEY (chatId, field)) WITHOUT ROWID;`
    )
    const have = new Set(
      (db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]).map((c) => c.name)
    )
    for (const [field, columns] of Object.entries(COUNTED))
      if (columns.every((c) => have.has(c)))
        db.exec(
          `CREATE TRIGGER IF NOT EXISTS count_${field}_sets AFTER UPDATE OF ${columns.join(', ')} ON chats
           BEGIN ${countUp('NEW.id', `'${field}'`)}; END`
        )
    ready.add(db)
  }
  return db
}

/** An agent's latest changes, newest first. */
export function editsOf(db: Db, chatId: string, max = 20): Edit[] {
  const rows = log(db)
    .prepare(
      `SELECT e.*, (SELECT MAX(u.id) FROM session_edits u WHERE u.undoes = e.id) AS undoneBy
       FROM session_edits e WHERE chatId = ? ORDER BY id DESC LIMIT ?`
    )
    .all(chatId, max) as (EditRow & { undoneBy: number | null })[]
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    field: r.field,
    old: JSON.parse(r.oldValue) as Value,
    new: JSON.parse(r.newValue) as Value,
    reason: r.reason,
    undoes: r.undoes,
    undoneBy: r.undoneBy
  }))
}

export interface FieldDeps {
  db: Db
  fields: Record<string, Editable>
  /** The agent as it is now, read again after every step; null when it is gone or of another project. */
  target: (chatId: string) => Target | null
}

export interface Outcome {
  ok: boolean
  line: string
}

const CLOSED = 'it is closed: conductor_reopen_session opens it first'

/** Why this change cannot be made to this agent now, or the value to set. Writes nothing. */
function judge(
  d: FieldDeps,
  t: Target,
  c: Change,
  quote?: string
): { ok: true; field: string; value: Value; no?: true } | { ok: false; line: string } {
  const name = fieldName(c.field, d.fields)
  if (!name)
    return { ok: false, line: `${c.field}: no such field. conductor_session_fields lists them.` }
  if (Object.hasOwn(FIXED, name))
    return {
      ok: false,
      line: `${name}${name === c.field ? '' : ` (${c.field})`}: cannot be changed, ${FIXED[name].why}.`
    }
  const f = d.fields[name]
  const no = (why: string): { ok: false; line: string } => ({ ok: false, line: `${name}: ${why}.` })
  if (f.open && t.row.closedAt != null) return no(CLOSED)
  const p = f.parse(c.value, t)
  if (!p.ok) return no(p.why)
  const now = f.read(t)
  if (c.expect !== undefined) {
    const e = c.expect === null ? null : f.parse(c.expect, t)
    const want = e === null ? null : e.ok ? e.value : c.expect
    if (!same(want, now))
      return no(`it is ${show(now)} now, not ${show(c.expect)}: look again before you change it`)
  }
  if (same(p.value, now) && c.note === undefined && c.why === undefined)
    return { ok: true, field: name, value: p.value, no: true }
  const held = f.held?.(t, { value: p.value, quote })
  return held ? no(held) : { ok: true, field: name, value: p.value }
}

function record(
  db: Db,
  chatId: string,
  field: string,
  was: Look,
  is: Look,
  reason: string,
  undoes: number | null
): number {
  return Number(
    log(db)
      .prepare(
        'INSERT INTO session_edits (chatId, at, field, oldValue, newValue, before, after, reason, undoes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        chatId,
        Date.now(),
        field,
        JSON.stringify(was.v),
        JSON.stringify(is.v),
        JSON.stringify(was.s ?? null),
        JSON.stringify({ s: is.s ?? null, n: is.n }),
        reason.slice(0, 300),
        undoes
      ).lastInsertRowid
  )
}

class Moved extends Error {}

interface Look {
  v: Value
  s: unknown
  /** How often it had been set. */
  n: number
}
const sets = (d: FieldDeps, name: string, t: Target): number =>
  setsOf(d.db, t.row.chatId, name) + (d.fields[name].sets?.(t) ?? 0)

/**
 * One step. The write goes through a gate that looks again at that moment (`still`: why it may not be made any
 * more), and the value is read back right there: what the answer and the record say is what this change did.
 */
async function step(
  d: FieldDeps,
  chatId: string,
  name: string,
  run: (t: Target, gate: Gate) => Promise<Done> | Done,
  reason: string,
  undoes: number | null,
  still: (t: Target) => string | null
): Promise<Outcome> {
  const f = d.fields[name]
  const t = d.target(chatId)
  if (!t) return { ok: false, line: `${name}: that agent is gone.` }
  const look = (x: Target): Look => ({ v: f.read(x), s: f.snap(x), n: sets(d, name, x) })
  const was = look(t)
  let is: Look | null = null
  const gate: Gate = (write) => {
    const x = d.target(chatId)
    if (!x) throw new Moved(`${name}: that agent is gone.`)
    const no = still(x)
    if (no) throw new Moved(no)
    if (!same(f.snap(x), was.s) || sets(d, name, x) !== was.n)
      throw new Moved(
        `${name}: not changed. It was set to ${show(f.read(x))} meanwhile, and that stays: look again before you change it.`
      )
    const r = write()
    const y = d.target(chatId)
    if (y) is = look(y)
    return r
  }
  let r: Done
  try {
    r = await run(t, gate)
  } catch (e) {
    if (e instanceof Moved) return { ok: false, line: e.message }
    r = { ok: false, text: e instanceof Error ? e.message : String(e) }
  }
  const after = d.target(chatId)
  if (!after) return { ok: false, line: `${name}: that agent is gone.` }
  const wrote = is as Look | null
  if (!wrote || same(was.s, wrote.s))
    return {
      ok: r.ok,
      line: r.ok ? `${name}: already ${show(f.read(after))}.` : `${name}: not changed. ${r.text}`
    }
  const id = record(d.db, chatId, name, was, wrote, reason, undoes)
  const since =
    same(f.snap(after), wrote.s) && sets(d, name, after) === wrote.n
      ? ''
      : ` It was changed again since: ${show(f.read(after))}.`
  return {
    ok: r.ok,
    line: `${name}: ${show(was.v)} → ${show(wrote.v)} (change ${id}).${r.ok ? '' : ` ${r.text}`}${since}`
  }
}

/** All of them or none when one is refused beforehand; an operation's own refusal comes per field. */
export async function changeFields(
  d: FieldDeps,
  chatId: string,
  changes: Change[],
  o: { reason: string; quote?: string }
): Promise<Outcome[]> {
  const t = d.target(chatId)
  if (!t) return [{ ok: false, line: 'That agent is gone.' }]
  const plan = changes.map((c) => judge(d, t, c, o.quote))
  const names = plan.flatMap((p) => (p.ok ? [p.field] : []))
  const twice = names.find((n, i) => names.indexOf(n) !== i)
  if (twice) return [{ ok: false, line: `${twice}: named twice in one call. Nothing was changed.` }]
  if (plan.some((p) => !p.ok))
    return plan.map((p) =>
      p.ok
        ? { ok: false, line: `${p.field}: left as it is, because of the refusal in the same call.` }
        : { ok: false, line: p.line }
    )
  const out: Outcome[] = []
  for (const [i, p] of plan.entries()) {
    if (!p.ok) continue
    if (p.no) {
      out.push({ ok: true, line: `${p.field}: already ${show(p.value)}.` })
      continue
    }
    // Looked at again right before: an earlier change of this call, or the person, may have moved it.
    const now = d.target(chatId)
    const again = now ? judge(d, now, changes[i], o.quote) : null
    if (!again?.ok) out.push({ ok: false, line: again?.line ?? 'That agent is gone.' })
    else
      out.push(
        await step(
          d,
          chatId,
          p.field,
          (x, gate) =>
            d.fields[p.field].set(x, { ...changes[i], value: again.value, quote: o.quote }, gate),
          o.reason,
          null,
          // The same rules once more when it is written: the value expected, closed, the person's.
          (x) => {
            const j = judge(d, x, changes[i], o.quote)
            return j.ok ? null : j.line
          }
        )
      )
  }
  return out
}

/** Put back what one change made, while the field is still exactly as that change left it. */
export async function undoEdit(
  d: FieldDeps,
  id: number,
  reason: string
): Promise<Outcome & { chatId?: string }> {
  const e = log(d.db).prepare('SELECT * FROM session_edits WHERE id = ?').get(id) as
    EditRow | undefined
  const t = e && d.target(e.chatId)
  if (!e || !t) return { ok: false, line: `There is no change ${id} in this project.` }
  const no = (why: string): Outcome & { chatId: string } => ({
    ok: false,
    line: `Change ${id} (${e.field}) not undone: ${why}.`,
    chatId: e.chatId
  })
  const f = d.fields[e.field]
  if (!f) return no('that field cannot be changed any more')
  if (editsOf(d.db, e.chatId, 1000).find((x) => x.id === id)?.undoneBy)
    return no('it was undone already')
  if (f.open && t.row.closedAt != null) return no(CLOSED)
  // Undoing an undo sets a value anew: over the person's own setting it needs their order again.
  const held = e.undoes ? f.held?.(t, { value: JSON.parse(e.oldValue) as Value }) : null
  if (held) return no(held)
  const left = JSON.parse(e.after) as { s: unknown; n: number }
  if (!same(f.snap(t), left.s) || sets(d, e.field, t) !== left.n)
    return no(`it was changed or the agent worked since (it is ${show(f.read(t))} now)`)
  return {
    ...(await step(
      d,
      e.chatId,
      e.field,
      (x, gate) => f.restore(x, JSON.parse(e.before), gate),
      reason,
      id,
      (x) => (f.open && x.row.closedAt != null ? no(CLOSED).line : null)
    )),
    chatId: e.chatId
  }
}

/** The whole card as lines: what can be changed and to what, then the rest with its reason. */
export function describeFields(d: FieldDeps, t: Target, only?: string[]): string {
  const want = only?.length ? new Set(only.map((n) => fieldName(n, d.fields) ?? n)) : null
  const unknown = [...(want ?? [])].filter(
    (n) => !Object.hasOwn(d.fields, n) && !Object.hasOwn(FIXED, n)
  )
  const open = Object.entries(d.fields).filter(([n]) => !want || want.has(n))
  const rest = Object.entries(FIXED).filter(([n]) => !want || want.has(n))
  return [
    ...(open.length ? ['Can be changed (conductor_update_session):'] : []),
    ...open.map(([n, f]) => {
      const held = f.open && t.row.closedAt != null ? CLOSED : null
      return `- ${n}: ${show(f.read(t))} · takes ${f.takes}${held ? ` · not now: ${held}` : ''}`
    }),
    ...(rest.length ? ['Cannot be changed, and why:'] : []),
    ...rest.map(([n, f]) => `- ${n}: ${f.read ? `${show(f.read(t))} · ` : ''}${f.why}`),
    ...unknown.map((n) => `- ${n}: no such field`)
  ].join('\n')
}
