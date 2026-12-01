import type Database from 'better-sqlite3'
import { randomBytes } from 'node:crypto'
import {
  GLOBAL_SCOPE,
  RULES_PER_SCOPE,
  cleanRuleText,
  type ConductorRule,
  type RuleSource
} from '../shared/conductor-rules'

/**
 * Where the Conductor rules live: one table, `scope` '' for global or a workspace id. Plain
 * functions over a database handle (no Electron), so they run against an in-memory one in tests.
 * A removed rule is kept for a while (`deletedAt`) so Settings' Undo and "put it back" in chat
 * can restore it exactly; it is purged after a day.
 */
type Db = Database.Database

const UNDO_KEEP_MS = 24 * 3600_000

function ensure(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS conductor_rules (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    text TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    position REAL NOT NULL,
    source TEXT NOT NULL DEFAULT 'person',
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL,
    deletedAt INTEGER
  )`)
}

interface Row {
  id: string
  scope: string
  text: string
  enabled: number
  position: number
  source: string
  createdAt: number
  updatedAt: number
}

const toRule = (r: Row): ConductorRule => ({
  id: r.id,
  scope: r.scope,
  text: r.text,
  enabled: !!r.enabled,
  position: r.position,
  source: (['person', 'conductor', 'phone'].includes(r.source) ? r.source : 'person') as RuleSource,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt
})

/** Every live rule: global ones, and those of `workspaceId` when given (else of every project). */
export function listRules(db: Db, workspaceId?: string, now = Date.now()): ConductorRule[] {
  ensure(db)
  db.prepare('DELETE FROM conductor_rules WHERE deletedAt IS NOT NULL AND deletedAt < ?').run(
    now - UNDO_KEEP_MS
  )
  const rows = (
    workspaceId === undefined
      ? db.prepare('SELECT * FROM conductor_rules WHERE deletedAt IS NULL').all()
      : db
          .prepare('SELECT * FROM conductor_rules WHERE deletedAt IS NULL AND scope IN (?, ?)')
          .all(GLOBAL_SCOPE, workspaceId)
  ) as Row[]
  return rows
    .map(toRule)
    .sort((a, b) =>
      a.scope === b.scope
        ? a.position - b.position || a.createdAt - b.createdAt
        : a.scope === GLOBAL_SCOPE
          ? -1
          : b.scope === GLOBAL_SCOPE
            ? 1
            : a.scope.localeCompare(b.scope)
    )
}

export function getRule(db: Db, id: string): ConductorRule | null {
  ensure(db)
  const r = db
    .prepare('SELECT * FROM conductor_rules WHERE id = ? AND deletedAt IS NULL')
    .get(id.trim()) as Row | undefined
  return r ? toRule(r) : null
}

/** A short id the Conductor can say back ("r7k2qa"). */
function newId(db: Db): string {
  for (;;) {
    const id =
      'r' + randomBytes(4).toString('base64url').replace(/[-_]/g, '').slice(0, 5).toLowerCase()
    if (id.length === 6 && !db.prepare('SELECT 1 FROM conductor_rules WHERE id = ?').get(id))
      return id
  }
}

export type AddResult = { ok: true; rule: ConductorRule } | { ok: false; error: string }

/** Add a rule at the end of its scope. The same text already there (any case) is returned, not doubled. */
export function addRule(
  db: Db,
  scope: string,
  text: string,
  source: RuleSource = 'person',
  now = Date.now()
): AddResult {
  ensure(db)
  const clean = cleanRuleText(text)
  if (!clean) return { ok: false, error: 'A rule needs some words.' }
  const same = db
    .prepare(
      'SELECT * FROM conductor_rules WHERE scope = ? AND deletedAt IS NULL AND lower(text) = lower(?)'
    )
    .get(scope, clean) as Row | undefined
  if (same) return { ok: true, rule: toRule(same) }
  const count = (
    db
      .prepare('SELECT COUNT(*) AS n FROM conductor_rules WHERE scope = ? AND deletedAt IS NULL')
      .get(scope) as { n: number }
  ).n
  if (count >= RULES_PER_SCOPE)
    return { ok: false, error: `That list already has ${RULES_PER_SCOPE} rules; remove one first.` }
  const last = db
    .prepare('SELECT MAX(position) AS p FROM conductor_rules WHERE scope = ? AND deletedAt IS NULL')
    .get(scope) as { p: number | null }
  const id = newId(db)
  db.prepare(
    `INSERT INTO conductor_rules (id, scope, text, enabled, position, source, createdAt, updatedAt)
     VALUES (?, ?, ?, 1, ?, ?, ?, ?)`
  ).run(id, scope, clean, (last.p ?? 0) + 1, source, now, now)
  return { ok: true, rule: getRule(db, id)! }
}

/** Change a rule's words and/or switch it on or off. Null when there is no such rule. */
export function updateRule(
  db: Db,
  id: string,
  patch: { text?: string; enabled?: boolean },
  now = Date.now()
): ConductorRule | null {
  const r = getRule(db, id)
  if (!r) return null
  const text = patch.text !== undefined ? cleanRuleText(patch.text) || r.text : r.text
  const enabled = patch.enabled ?? r.enabled
  db.prepare('UPDATE conductor_rules SET text = ?, enabled = ?, updatedAt = ? WHERE id = ?').run(
    text,
    enabled ? 1 : 0,
    now,
    r.id
  )
  return getRule(db, r.id)
}

/** Remove a rule (kept a day for Undo). The rule as it was, or null when there is none. */
export function removeRule(db: Db, id: string, now = Date.now()): ConductorRule | null {
  const r = getRule(db, id)
  if (!r) return null
  db.prepare('UPDATE conductor_rules SET deletedAt = ? WHERE id = ?').run(now, r.id)
  return r
}

/** Undo a removal: the rule comes back where it was. */
export function restoreRule(db: Db, id: string, now = Date.now()): ConductorRule | null {
  ensure(db)
  const n = db
    .prepare(
      'UPDATE conductor_rules SET deletedAt = NULL, updatedAt = ? WHERE id = ? AND deletedAt IS NOT NULL'
    )
    .run(now, id.trim()).changes
  return n ? getRule(db, id) : null
}

/** Put a scope's rules in this order (ids not in the scope are ignored; missing ones go last). */
export function reorderRules(db: Db, scope: string, ids: string[]): void {
  ensure(db)
  const live = listRules(db, scope === GLOBAL_SCOPE ? undefined : scope).filter(
    (r) => r.scope === scope
  )
  const order = [
    ...ids.map((id) => live.find((r) => r.id === id)).filter((r): r is ConductorRule => !!r),
    ...live.filter((r) => !ids.includes(r.id))
  ]
  const set = db.prepare('UPDATE conductor_rules SET position = ? WHERE id = ?')
  db.transaction(() => order.forEach((r, i) => set.run(i + 1, r.id)))()
}
