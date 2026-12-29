import type Database from 'better-sqlite3'

/**
 * What Statistics takes from the old saved transcripts (`chat_data`: 230 MB in 32 rows on the person's
 * Mac), counted once per transcript and kept beside them. Reading and parsing them all again was a
 * third of every opening of the page.
 *
 * Kept counts can never be of another text than the one saved: triggers in the store itself give a
 * transcript a new `rev` on every insert, change and delete, whoever writes (an older version of the
 * app too), and counts are only kept, and only used, for the `rev` they were counted from.
 */

/** Goes up when `countTranscript` counts differently: every kept count is then made again. */
export const COUNT_RULES = 1

/** `>> 12`: 52 bits, so the number survives JavaScript as it is. */
const AGAIN = 'INSERT INTO chat_counts (id, rev, rules) VALUES (NEW.id, random() >> 12, 0);'

/**
 * The table, its triggers, and a place for every transcript already there. No transcript is read.
 * All of it or nothing: a table without its triggers would keep counts of a text that changed.
 *
 * `IF NOT EXISTS` never changes what a store already has. A trigger or the table that has to be
 * different needs a NEW NAME (and the old one dropped); `COUNT_RULES` only covers how is counted.
 */
export function ensureOldCounts(db: Database.Database): void {
  const setUp = db.transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS chat_counts (
      id TEXT PRIMARY KEY, rev INTEGER NOT NULL, rules INTEGER NOT NULL, messages INTEGER, turns TEXT
    );
    CREATE TRIGGER IF NOT EXISTS chat_counts_new AFTER INSERT ON chat_data BEGIN
      DELETE FROM chat_counts WHERE id = NEW.id; ${AGAIN}
    END;
    CREATE TRIGGER IF NOT EXISTS chat_counts_changed AFTER UPDATE ON chat_data BEGIN
      DELETE FROM chat_counts WHERE id IN (OLD.id, NEW.id); ${AGAIN}
    END;
    CREATE TRIGGER IF NOT EXISTS chat_counts_gone AFTER DELETE ON chat_data BEGIN
      DELETE FROM chat_counts WHERE id = OLD.id;
    END;
    INSERT OR IGNORE INTO chat_counts (id, rev, rules) SELECT id, random() >> 12, 0 FROM chat_data;
  `))
  setUp()
}

export interface OldCount {
  id: string
  workspaceId: string
  /** Its messages, the app's own notes left out. */
  messages: number
  /** When each assistant message (a turn) was written, in the transcript's order. */
  turns: number[]
}
/** Counts made just now, to be kept: only the connection that may write can do that. */
export interface CountedNow {
  id: string
  rev: number
  messages: number
  turns: string
}

export function countTranscript(json: string): Pick<OldCount, 'messages' | 'turns'> {
  const out = { messages: 0, turns: [] as number[] }
  try {
    const items = JSON.parse(json) as {
      kind?: string
      msg?: { role?: string; at?: number; system?: boolean }
    }[]
    if (!Array.isArray(items)) return out
    for (const it of items) {
      if (it?.kind !== 'msg' || !it.msg || it.msg.system) continue
      out.messages += 1
      if (it.msg.role === 'assistant' && typeof it.msg.at === 'number') out.turns.push(it.msg.at)
    }
  } catch {
    // one corrupt transcript shouldn't blank the dashboard
  }
  return out
}

/** Stands in for `chat_counts` where it could not be made (a full disk): nothing is kept, all is counted. */
const NONE_KEPT =
  '(SELECT NULL AS id, NULL AS rev, NULL AS rules, NULL AS messages, NULL AS turns)'

/** Every old transcript's counts, in the order they are stored. Reads only the ones not counted yet. */
export function oldCounts(db: Database.Database): { counts: OldCount[]; counted: CountedNow[] } {
  const counted: CountedNow[] = []
  const counts: OldCount[] = []
  const kept = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chat_counts'").get()
    ? 'chat_counts'
    : NONE_KEPT
  const rows = db
    .prepare(
      `SELECT d.id, c.workspaceId, n.rules, n.messages, n.turns
         FROM chat_data d JOIN chats c ON c.id = d.id LEFT JOIN ${kept} n ON n.id = d.id
        ORDER BY d.rowid`
    )
    .all() as {
    id: string
    workspaceId: string
    rules: number | null
    messages: number
    turns: string
  }[]
  // One statement for the text and its `rev`: they always belong together.
  const text = db.prepare(
    `SELECT d.data, n.rev FROM chat_data d LEFT JOIN ${kept} n ON n.id = d.id WHERE d.id = ?`
  )
  for (const { id, workspaceId, rules, messages, turns } of rows) {
    if (rules === COUNT_RULES) {
      counts.push({ id, workspaceId, messages, turns: JSON.parse(turns) as number[] })
      continue
    }
    const now = text.get(id) as { data: string; rev: number | null } | undefined
    if (!now) continue // deleted this moment
    const c = countTranscript(now.data)
    counts.push({ id, workspaceId, ...c })
    if (now.rev !== null)
      counted.push({ id, rev: now.rev, messages: c.messages, turns: JSON.stringify(c.turns) })
  }
  return { counts, counted }
}

/** Keep them, unless the transcript changed since it was counted. */
export function keepOldCounts(db: Database.Database, counted: CountedNow[]): void {
  if (!counted.length) return
  const put = db.prepare(
    'UPDATE chat_counts SET rules = ?, messages = ?, turns = ? WHERE id = ? AND rev = ?'
  )
  db.transaction(() => {
    for (const c of counted) put.run(COUNT_RULES, c.messages, c.turns, c.id, c.rev)
  })()
}
