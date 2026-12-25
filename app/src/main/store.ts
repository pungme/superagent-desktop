import { ensureChatSpaceColumn, VISIBLE_CHATS_WHERE, chatInSpace, elsewhere } from './chat-spaces'
import { AUTO_FROM_KEY, AUTO_PICK_KEY, isAutoModel, readAutoPick } from '../shared/auto-model'
import { deskGone } from './terminal-gone'
import { ensureUserApps } from './user-apps-store'
import {
  ensureArchiveColumn,
  setChatsArchived,
  chatIsArchived,
  listArchivedChats,
  setProjectArchived,
  projectIsArchived,
  listArchivedProjects,
  type ArchivedChat,
  type ArchivedProject
} from './chat-archive'
import { TailCache } from '../shared/tail-cache'
import { linkPath } from './platform-shell'
import {
  initTranscripts,
  loadTranscript,
  loadTranscriptTail,
  readTranscriptTail,
  readTranscript,
  saveTranscriptPatch,
  transcriptRequest
} from './transcripts'
import { foldStatusRows } from '../shared/agent-status'
import { swapSessions, type AgentSessions } from '../shared/agent-sessions'
import type { TranscriptPatch } from '../shared/transcript'
import type { LogMark, SentMessage } from '../shared/lost-sends'
import { isMainOwnedKey } from '../shared/kv-owned'
import { NOW_MAX } from '../shared/chat-now'
import { app, ipcMain } from 'electron'
import { join, sep } from 'path'
import {
  mkdirSync,
  writeFileSync,
  unlinkSync,
  readFileSync,
  existsSync,
  lstatSync,
  rmSync,
  realpathSync
} from 'fs'
import Database from 'better-sqlite3'
import { randomUUID } from 'crypto'
import { toProvider, type AgentProvider } from '../shared/agent-provider'
import { broadcastToWindows } from './util'
import { deskRoot } from './desk'
import { readThumbnail } from './companion/attachments'
import { ensureFavoriteColumns } from './favorites'
import { forgetAgentSession, sessionHomes, type SessionHomes } from './incognito'
import { lastVisibleText, type QuietRow } from '../shared/quiet-turns'
import { finishes, finishesByProject, tallyFinishes } from '../shared/finished-work'
import { extraStats, weeklySummary, type StatRow } from '../shared/stats-extra'
import { withTurnEndTokens, freshTokens, type TokenRow } from '../shared/token-sources'
import { retryAsync, rideOutOtherPrograms } from './sqlite-retry'
import { healthLog } from './health'
import { inWorktree } from '../shared/worktree-path'

/**
 * Superagent persistence: groups → workspaces → tabs.
 * A workspace = a project folder. A tab = a claude/shell/browser pane.
 */

export interface Group {
  id: string
  name: string
  color: string
  collapsed: number
  position: number
}

export type WorkspaceKind = 'app' | 'browser'

export interface Workspace {
  id: string
  groupId: string
  name: string
  path: string
  position: number
  browserUrl: string | null
  lastSessionId: string | null
  kind: WorkspaceKind
  /** The Space (the person's "workspace": work, hobby…) this project belongs to. */
  spaceId?: string | null
  /** When it was archived (chat-archive.ts): out of the window's tree; null otherwise. */
  archivedAt?: number | null
}

/** A person's own workspace ("WePush", "Hobby"): a set of projects shown on their own. */
export interface Space {
  id: string
  name: string
  position: number
}

let db: Database.Database

/** Shared connection to cove.db. Call after initStore() has run (during app startup). */
export function getDb(): Database.Database {
  return db
}

/**
 * A prepared statement, kept: the Conductor's list asks getChat / getChatProvider / kvGet for every
 * agent on every read, and compiling the same SQL each time was half of that read (336 agents:
 * 29 ms of ~60 in prepare). Only for plain .get/.all (no pluck/raw/iterate, which change or hold
 * the statement). Kept per connection, so a re-opened store compiles again.
 */
const prepared = new WeakMap<Database.Database, Map<string, Database.Statement>>()
function stmt(sql: string): Database.Statement {
  let m = prepared.get(db)
  if (!m) prepared.set(db, (m = new Map()))
  let st = m.get(sql)
  if (!st) m.set(sql, (st = db.prepare(sql)))
  return st
}

const COLORS = ['#8b8ff8', '#6ee7b7', '#fbbf24', '#f472b6', '#60a5fa', '#fb923c']

export function initStore(): void {
  const dbPath = join(app.getPath('userData'), 'cove.db')
  // Tried again on start-up (registerStoreIpc): a connection left from a failed try goes first.
  if (db?.open)
    try {
      db.close()
    } catch {
      // already unusable
    }
  // Another program on the file (a backup, a copy tool) is waited out, at open and at every write
  // later, instead of failing (sqlite-retry.ts).
  db = rideOutOtherPrograms(new Database(dbPath, { timeout: 5000 }), { log: healthLog })
  db.pragma('journal_mode = WAL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT NOT NULL,
      collapsed INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      groupId TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      position INTEGER NOT NULL,
      browserUrl TEXT,
      lastSessionId TEXT
    );
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY,
      workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      title TEXT,
      claudeSessionId TEXT,
      provider TEXT,
      position INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0,
      updatedAt INTEGER NOT NULL DEFAULT 0,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      ts INTEGER NOT NULL,
      workspaceId TEXT,
      kind TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
    CREATE TABLE IF NOT EXISTS history (
      url TEXT PRIMARY KEY,
      title TEXT,
      visitCount INTEGER NOT NULL DEFAULT 1,
      lastVisit INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    -- The project's board. Outlives any one conversation, which is the point:
    -- a chat ends, the work it left behind doesn't.
    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo',
      -- The conversation that last touched this card, so a card can take you
      -- back to the work rather than just describing it.
      chatId TEXT,
      branch TEXT,
      position REAL NOT NULL DEFAULT 0,
      images TEXT NOT NULL DEFAULT '[]',
      -- Free-form labels the agent (or you) put on an item — "bug", "P1",
      -- "ios", whatever helps. JSON array, since SQLite has no array type.
      tags TEXT NOT NULL DEFAULT '[]',
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cards_ws ON cards(workspaceId, status, position);
    -- The Computer's Calendar app. Standalone (not per project) — it's the
    -- desktop's own calendar, like a real machine has one.
    CREATE TABLE IF NOT EXISTS calendar_events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      -- ISO 8601. All-day events store a date (YYYY-MM-DD); timed events store a
      -- full local datetime (YYYY-MM-DDTHH:mm).
      start TEXT NOT NULL,
      end TEXT,
      allDay INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      color TEXT,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_calendar_start ON calendar_events(start);
    -- The companion's view of a conversation: append-only, numbered per chat,
    -- written by main from the agent's stream. A phone that reconnects asks for
    -- "everything after N" and gets exactly that.
    CREATE TABLE IF NOT EXISTS chat_events (
      chatId TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      kind TEXT NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (chatId, seq)
    );
    -- Phones paired with this Mac. The secret is safeStorage-encrypted; the
    -- token is stored hashed, so the table alone lets nobody in.
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT '',
      secret BLOB NOT NULL,
      tokenHash TEXT NOT NULL,
      pushToken TEXT,
      pushEnv TEXT NOT NULL DEFAULT 'production',
      createdAt INTEGER NOT NULL,
      lastSeenAt INTEGER
    );
    -- "Send when it finishes": a message a phone chose to hold rather than
    -- interject, kept here (not just in the phone's own memory) so the Mac is
    -- the one that actually sends it once the turn ends — that happens whether
    -- or not the phone is still open, backgrounded, or even on the network.
    CREATE TABLE IF NOT EXISTS queued_sends (
      id TEXT PRIMARY KEY,
      chatId TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      createdAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_queued_sends_chat ON queued_sends(chatId, createdAt);

    -- What is typed in a chat's composer and not yet sent. Kept here, not in
    -- the window, so it is still there after a restart and the phone can pick
    -- up the same sentence.
    CREATE TABLE IF NOT EXISTS drafts (
      chatId TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      updatedAt INTEGER NOT NULL
    );
  `)

  // Migration: pictures on a list item, for databases that predate them.
  const cardCols = db.prepare('PRAGMA table_info(cards)').all() as { name: string }[]
  if (cardCols.length && !cardCols.some((c) => c.name === 'images')) {
    db.exec("ALTER TABLE cards ADD COLUMN images TEXT NOT NULL DEFAULT '[]'")
  }
  // Migration: free-form tags on an item, for databases that predate them.
  if (cardCols.length && !cardCols.some((c) => c.name === 'tags')) {
    db.exec("ALTER TABLE cards ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'")
  }

  // Migration: a paired phone's secret is rotated (nextSecret waits for the phone to prove it
  // holds it; rotatedAt is when the secret last changed), for databases that predate it.
  const devCols = db.prepare('PRAGMA table_info(devices)').all() as { name: string }[]
  if (devCols.length && !devCols.some((c) => c.name === 'nextSecret')) {
    db.exec('ALTER TABLE devices ADD COLUMN nextSecret BLOB')
    db.exec('ALTER TABLE devices ADD COLUMN rotatedAt INTEGER')
  }

  // Migration: add the project-kind column to pre-existing databases.
  const cols = db.prepare('PRAGMA table_info(workspaces)').all() as { name: string }[]
  if (!cols.some((c) => c.name === 'kind')) {
    db.exec("ALTER TABLE workspaces ADD COLUMN kind TEXT NOT NULL DEFAULT 'app'")
  }

  // Migration: a numeric payload on events — token counts ride on kind='tokens'.
  const evCols = db.prepare('PRAGMA table_info(events)').all() as { name: string }[]
  if (!evCols.some((c) => c.name === 'n')) {
    db.exec('ALTER TABLE events ADD COLUMN n INTEGER NOT NULL DEFAULT 0')
  }

  // Migration: chats used to be one-per-workspace (workspaceId was the primary
  // key), which is why "New chat" had to delete the old one — there was nowhere
  // to put a second. Re-key by chat id and carry each existing transcript over
  // as that project's first chat, keeping its resumable claude session.
  const chatCols = db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]
  if (!chatCols.some((c) => c.name === 'id')) {
    const existing = db.prepare('SELECT workspaceId, data FROM chats').all() as {
      workspaceId: string
      data: string
    }[]
    const sessions = db.prepare('SELECT id, lastSessionId FROM workspaces').all() as {
      id: string
      lastSessionId: string | null
    }[]
    const sessionFor = new Map(sessions.map((w) => [w.id, w.lastSessionId]))

    db.exec(`
      DROP TABLE chats;
      CREATE TABLE chats (
        id TEXT PRIMARY KEY,
        workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        title TEXT,
        claudeSessionId TEXT,
        position INTEGER NOT NULL DEFAULT 0,
        updatedAt INTEGER NOT NULL DEFAULT 0,
        data TEXT NOT NULL
      );
    `)
    const insert = db.prepare(
      'INSERT INTO chats (id, workspaceId, title, claudeSessionId, position, updatedAt, data) VALUES (?, ?, ?, ?, 0, ?, ?)'
    )
    const now = Date.now()
    for (const row of existing) {
      insert.run(
        randomUUID(),
        row.workspaceId,
        null,
        sessionFor.get(row.workspaceId) ?? null,
        now,
        row.data
      )
    }
  }

  // Migration: a chat may run in its own git worktree; cwd overrides the project
  // path. Runs AFTER the rekey migration above, which recreates the table.
  const chatCols2 = db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]
  if (chatCols2.length > 0 && !chatCols2.some((c) => c.name === 'cwd')) {
    db.exec('ALTER TABLE chats ADD COLUMN cwd TEXT')
  }

  // Migration: which agent backend a chat runs on. NULL means the chat predates
  // the second backend, which can only have been Claude — and `claudeSessionId`
  // holds a Claude session id, so it must keep being read as one.
  const chatCols3 = db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]
  if (chatCols3.length > 0 && !chatCols3.some((c) => c.name === 'provider')) {
    db.exec('ALTER TABLE chats ADD COLUMN provider TEXT')
  }

  // Migration: the model a conversation runs on. The picker used to write one
  // global value that every chat read, so switching the model in one session
  // switched it under every other — the same shape as the provider bug above.
  // NULL means "use the app's default", which keeps old chats behaving as they
  // did.
  const chatCols4 = db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]
  if (chatCols4.length > 0 && !chatCols4.some((c) => c.name === 'model')) {
    db.exec('ALTER TABLE chats ADD COLUMN model TEXT')
  }

  const chatCols5 = db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]
  if (chatCols5.length > 0 && !chatCols5.some((c) => c.name === 'pinned')) {
    db.exec('ALTER TABLE chats ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
  }

  // Migration: when a chat was pinned, not just that it is — pinned rows used
  // to sort by updatedAt, so the Pinned list reshuffled itself every time a
  // pinned chat so much as got a new message, which read as random reordering.
  // Pin order is fixed at the moment you pin it instead.
  // Migration: each agent's own session of a chat, kept while another agent
  // has the chat, so switching back resumes it (agentSessions, JSON).
  const chatCols7 = db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]
  if (chatCols7.length > 0 && !chatCols7.some((c) => c.name === 'agentSessions')) {
    db.exec('ALTER TABLE chats ADD COLUMN agentSessions TEXT')
  }

  // An incognito chat is kept for the session only: not on the phone, deleted
  // when it is closed or Superagent quits (incognito.ts, purgeIncognitoChats).
  const chatCols8 = db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]
  if (chatCols8.length > 0 && !chatCols8.some((c) => c.name === 'incognito')) {
    db.exec('ALTER TABLE chats ADD COLUMN incognito INTEGER NOT NULL DEFAULT 0')
  }

  // Favorites (shared/favorites.ts): the star, and the daily sweep's own marks.
  ensureFavoriteColumns(db)

  const chatCols6 = db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]
  if (chatCols6.length > 0 && !chatCols6.some((c) => c.name === 'pinnedAt')) {
    db.exec('ALTER TABLE chats ADD COLUMN pinnedAt INTEGER')
    db.exec('UPDATE chats SET pinnedAt = updatedAt WHERE pinned = 1')
  }

  // Conductor: a project can keep one Main chat that routes to worker sessions
  // (docs: .superagent/cto-mode/plan.md). Plain nullable or defaulted columns, added once.
  const wsCols = db.prepare('PRAGMA table_info(workspaces)').all() as { name: string }[]
  for (const [col, def] of [
    ['conductorChatId', 'TEXT'],
    ['conductorNextTicket', 'INTEGER NOT NULL DEFAULT 101'],
    ['conductorRouting', "TEXT NOT NULL DEFAULT 'confirm'"]
  ] as const)
    if (wsCols.length > 0 && !wsCols.some((c) => c.name === col))
      db.exec(`ALTER TABLE workspaces ADD COLUMN ${col} ${def}`)
  const conductorChatCols = db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]
  for (const [col, def] of [
    ['conductorParentId', 'TEXT'],
    ['ticketNumber', 'INTEGER'],
    ['conductorClosedAt', 'INTEGER'],
    ['conductorSummary', 'TEXT'],
    // Conductor keeps it going: off switch, how many times it sent the session on, and why it stopped.
    ['conductorKeepOff', 'INTEGER NOT NULL DEFAULT 0'],
    ['conductorNudges', 'INTEGER NOT NULL DEFAULT 0'],
    ['conductorNudgedAt', 'INTEGER'],
    ['conductorKeepNote', 'TEXT'],
    // "Keep going until done" (shared/keep-until-done.ts): the switch, the continues of this run,
    // when the run started (the 12 h ceiling) and why it stopped, until the person writes again.
    ['keepUntilDone', 'INTEGER NOT NULL DEFAULT 0'],
    ['keepRunCount', 'INTEGER NOT NULL DEFAULT 0'],
    ['keepRunStartedAt', 'INTEGER'],
    ['keepRunNote', 'TEXT'],
    // Verification: the review of this work (JSON, shared/conductor-review.ts), and on a reviewer's own
    // row what it reviews (the author's chat id, or 'main').
    ['conductorReview', 'TEXT'],
    ['conductorReviewOf', 'TEXT'],
    // Where it stands (shared/conductor-state.ts): judged from its last reply at each turn end, or
    // marked by the person / Conductor; the rules version it was judged with, and why.
    ['conductorState', 'TEXT'],
    ['conductorStateWhy', 'TEXT'],
    ['conductorStateBy', 'TEXT'],
    ['conductorStateVersion', 'INTEGER'],
    // A hand mark's one-line note and when it was set (ms); empty for a judged state.
    ['conductorStateNote', 'TEXT'],
    ['conductorStateAt', 'INTEGER'],
    // The topic icon the Conductor chose (an AgentTopic key); empty means "guess it".
    ['conductorIcon', 'TEXT'],
    // The finish (shared/conductor-finish.ts finishSig) whose report is in the Conductor chat: set only
    // once it really is there, so a finished agent nobody reported is found again by the sweep.
    ['conductorReported', 'TEXT'],
    // When the person last looked at this chat (an agent they opened or kept expanded, or Main):
    // a finished agent is closed (by Superagent or by Main) only after it, shared/conductor-close.ts.
    ['conductorSeenAt', 'INTEGER']
  ] as const)
    if (conductorChatCols.length > 0 && !conductorChatCols.some((c) => c.name === col))
      db.exec(`ALTER TABLE chats ADD COLUMN ${col} ${def}`)

  // A conversation's transcript lives in a table of its own. In `chats` it sat
  // in the middle of every row, megabytes of it, and reading any column after
  // it (cwd, pinned, pinnedAt — added later, so stored after) walked all of
  // it: listing 76 chats read 345 MB and took 74 ms, on the main thread, every
  // 700 ms from the menu bar alone. Moved once; `chats.data` stays, empty.
  db.exec('CREATE TABLE IF NOT EXISTS chat_data (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  // Legacy blobs are retained; the worker migrates each chat atomically on first load.
  initTranscripts(app.getPath('userData'))

  // First run starts flat: projects with no group over them. A group is made
  // when the user asks for one (see FLAT_GROUP).
  const count = (db.prepare('SELECT COUNT(*) AS n FROM groups').get() as { n: number }).n
  if (count === 0) {
    db.prepare(
      'INSERT INTO groups (id, name, color, collapsed, position) VALUES (?, ?, ?, 0, 0)'
    ).run(randomUUID(), FLAT_GROUP, COLORS[0])
  }

  // Spaces: the person's workspaces (work, hobby). Every project belongs to exactly one;
  // projects from before this land in the default one, so nothing is lost.
  db.exec(
    'CREATE TABLE IF NOT EXISTS spaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL)'
  )
  const spaceCols = db.prepare('PRAGMA table_info(workspaces)').all() as { name: string }[]
  if (!spaceCols.some((c) => c.name === 'spaceId'))
    db.exec('ALTER TABLE workspaces ADD COLUMN spaceId TEXT')
  if ((db.prepare('SELECT COUNT(*) AS n FROM spaces').get() as { n: number }).n === 0)
    db.prepare('INSERT INTO spaces (id, name, position) VALUES (?, ?, 0)').run(
      DEFAULT_SPACE_ID,
      'Default'
    )
  db.prepare('UPDATE workspaces SET spaceId = ? WHERE spaceId IS NULL').run(
    (db.prepare('SELECT id FROM spaces ORDER BY position LIMIT 1').get() as { id: string }).id
  )

  // Loose chats (no project) carry their own Space: the one they were made in; older ones, the first.
  ensureChatSpaceColumn(
    db,
    DESKTOP_WORKSPACE_ID,
    (db.prepare('SELECT id FROM spaces ORDER BY position LIMIT 1').get() as { id: string }).id
  )
  // Archived chats (chat-archive.ts): kept whole, out of the lists.
  ensureArchiveColumn(db)
  // Apps made in Superagent (user-apps.ts).
  ensureUserApps(db)

  // E2E test hook: seed a deterministic workspace so tests don't need the native dialog.
  if (process.env.COVE_E2E_PROJECT) {
    const path = process.env.COVE_E2E_PROJECT
    const exists = db.prepare('SELECT id FROM workspaces WHERE path = ?').get(path)
    if (!exists) {
      // Never the Desktop group: the tree hides it, so a real store's copy lost the project.
      const group = db
        .prepare('SELECT id FROM groups WHERE id != ? ORDER BY position LIMIT 1')
        .get(DESKTOP_GROUP_ID) as { id: string }
      db.prepare(
        'INSERT INTO workspaces (id, groupId, name, path, position, browserUrl, lastSessionId) VALUES (?, ?, ?, ?, 0, NULL, NULL)'
      ).run(randomUUID(), group.id, 'e2e-project', path)
    }
  }
}

function nextPosition(table: 'groups' | 'workspaces', where?: [string, string]): number {
  const sql = where
    ? `SELECT COALESCE(MAX(position), -1) + 1 AS p FROM ${table} WHERE ${where[0]} = ?`
    : `SELECT COALESCE(MAX(position), -1) + 1 AS p FROM ${table}`
  const row = (where ? db.prepare(sql).get(where[1]) : db.prepare(sql).get()) as { p: number }
  return row.p
}

export interface TreeGroup extends Group {
  workspaces: Workspace[]
}

/**
 * Reserved ids for the desktop's own chat.
 *
 * A chat row must belong to a workspace (foreign key), and a workspace to a
 * group — so a chat that belongs to no project still needs both to exist. They
 * are filtered out of the tree, which is what every list of projects is built
 * from, so this pair never appears anywhere as a project.
 */
export const DESKTOP_GROUP_ID = '__desktop__'
export const DESKTOP_WORKSPACE_ID = '__desktop_chat__'

/** The sidebar section that holds browser tabs (the renderer names it too). */
export const TABS_GROUP = '__tabs'

/**
 * Projects that belong to no group — the sidebar draws them at the top level,
 * with no header over them.
 *
 * A group used to be the only place a project could live, so the first thing
 * the app ever asked of anyone was to file work they hadn't started yet. Now
 * projects start flat and a group is something you make when you actually
 * want one, and drag projects into. It is a real row in `groups` (a workspace
 * must belong to one) named like the tabs section, and hidden the same way.
 */
export const FLAT_GROUP = '__flat'

/** The ungrouped section, made the first time anything needs it. */
export function flatGroupId(): string {
  const g = db.prepare('SELECT id FROM groups WHERE name = ?').get(FLAT_GROUP) as
    { id: string } | undefined
  if (g) return g.id
  const id = randomUUID()
  // Above every group the user made: ungrouped work is what you see first.
  db.prepare('UPDATE groups SET position = position + 1').run()
  db.prepare(
    'INSERT INTO groups (id, name, color, collapsed, position) VALUES (?, ?, ?, 0, 0)'
  ).run(id, FLAT_GROUP, COLORS[0])
  return id
}

export function createGroup(name: string): string {
  const id = randomUUID()
  const color = COLORS[nextPosition('groups') % COLORS.length]
  db.prepare(
    'INSERT INTO groups (id, name, color, collapsed, position) VALUES (?, ?, ?, 0, ?)'
  ).run(id, name || 'New group', color, nextPosition('groups'))
  return id
}

/**
 * A group the user makes goes first: at the end it landed under every other group, out of sight in
 * a long sidebar. The window's "new group" and app_group alike.
 */
export function createGroupFirst(name: string): string {
  const id = createGroup(name)
  if (name !== TABS_GROUP && name !== FLAT_GROUP) {
    const rest = db.prepare('SELECT id FROM groups WHERE id != ? ORDER BY position').all(id) as {
      id: string
    }[]
    db.transaction(() => {
      ;[id, ...rest.map((g) => g.id)].forEach((gid, i) =>
        db.prepare('UPDATE groups SET position = ? WHERE id = ?').run(i, gid)
      )
    })()
  }
  return id
}

/** Drag a project into a group at a place (the sidebar's drop and app_group move). */
export function moveWorkspaceToGroup(
  workspaceId: string,
  toGroupId: string,
  toIndex: number
): void {
  const siblings = db
    .prepare('SELECT id FROM workspaces WHERE groupId = ? AND id != ? ORDER BY position')
    .all(toGroupId, workspaceId) as { id: string }[]
  const order = siblings.map((s) => s.id)
  order.splice(Math.max(0, Math.min(toIndex, order.length)), 0, workspaceId)
  db.transaction(() => {
    db.prepare('UPDATE workspaces SET groupId = ? WHERE id = ?').run(toGroupId, workspaceId)
    order.forEach((id, i) =>
      db.prepare('UPDATE workspaces SET position = ? WHERE id = ?').run(i, id)
    )
  })()
}

/** Drag a group to a place in the list. */
export function moveGroupTo(groupId: string, toIndex: number): void {
  const order = (
    db.prepare('SELECT id FROM groups WHERE id != ? ORDER BY position').all(groupId) as {
      id: string
    }[]
  ).map((g) => g.id)
  order.splice(Math.max(0, Math.min(toIndex, order.length)), 0, groupId)
  db.transaction(() => {
    order.forEach((id, i) => db.prepare('UPDATE groups SET position = ? WHERE id = ?').run(i, id))
  })()
}

export function updateGroup(
  id: string,
  patch: Partial<Pick<Group, 'name' | 'color' | 'collapsed'>>
): boolean {
  const cur = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as Group | undefined
  if (!cur) return false
  db.prepare('UPDATE groups SET name = ?, color = ?, collapsed = ? WHERE id = ?').run(
    patch.name ?? cur.name,
    patch.color ?? cur.color,
    patch.collapsed ?? cur.collapsed,
    id
  )
  return true
}

/** Deletes a group, moving its projects to the next one; the last group stays. */
export function deleteGroup(id: string): boolean {
  // The reserved sections are structure, not the user's own grouping.
  const row = db.prepare('SELECT name FROM groups WHERE id = ?').get(id) as
    { name: string } | undefined
  if (!row || row.name === FLAT_GROUP || row.name === TABS_GROUP) return false
  // Its projects come back to the top level rather than being filed into
  // whichever group happened to be next — and never deleted with it. This
  // used to refuse when it was the last group, because a project had to be
  // in one; ungrouped is a real place now, so the last group can go too.
  const flat = flatGroupId()
  const tx = db.transaction(() => {
    db.prepare('UPDATE workspaces SET groupId = ? WHERE groupId = ?').run(flat, id)
    db.prepare('DELETE FROM groups WHERE id = ?').run(id)
  })
  tx()
  return true
}

export function createWorkspace(groupId: string, name: string, path: string): string {
  const id = randomUUID()
  db.prepare(
    "INSERT INTO workspaces (id, groupId, name, path, position, browserUrl, lastSessionId, kind, spaceId) VALUES (?, ?, ?, ?, ?, NULL, NULL, 'app', ?)"
  ).run(id, groupId, name, path, nextPosition('workspaces', ['groupId', groupId]), activeSpaceId())
  return id
}

/** The group browser tabs live in, created on first use. */
export function tabsGroupId(): string {
  const g = db.prepare('SELECT id FROM groups WHERE name = ?').get(TABS_GROUP) as
    { id: string } | undefined
  return g?.id ?? createGroup(TABS_GROUP)
}

// Browser project: no folder to pick — give Claude a private scratch cwd so
// headless runs/routines have somewhere to work, and mark it kind='browser'.
export function createBrowserWorkspace(groupId: string, name: string, url?: string): string {
  const id = randomUUID()
  const path = join(app.getPath('userData'), 'browser-projects', id)
  mkdirSync(path, { recursive: true })
  db.prepare(
    "INSERT INTO workspaces (id, groupId, name, path, position, browserUrl, lastSessionId, kind, spaceId) VALUES (?, ?, ?, ?, ?, ?, NULL, 'browser', ?)"
  ).run(
    id,
    groupId,
    name,
    path,
    nextPosition('workspaces', ['groupId', groupId]),
    url ?? null,
    activeSpaceId()
  )
  return id
}

export function deleteWorkspace(id: string): void {
  for (const row of db.prepare('SELECT id FROM chats WHERE workspaceId=?').all(id) as {
    id: string
  }[])
    void transcriptRequest('clear', row.id).catch(console.error)
  deskGone(id)
  db.prepare('DELETE FROM workspaces WHERE id = ?').run(id)
  db.prepare('DELETE FROM chat_data WHERE id IN (SELECT id FROM chats WHERE workspaceId = ?)').run(
    id
  )
  db.prepare('DELETE FROM chats WHERE workspaceId = ?').run(id)
  // Routines have no FK cascade, so a deleted project used to leave its routines
  // behind — orphans that kept running hourly, invisible in the UI (no project
  // to show them under) and driving the browser in the background. Delete them.
  try {
    db.prepare('DELETE FROM routines WHERE workspaceId = ?').run(id)
  } catch {
    // routines table not created yet (no routine ever made) — nothing to clean.
  }
}

/** Every project of every Space (phone, disk sweeps and other things that are not the window). */
export function getFullTree(): TreeGroup[] {
  const groups = (db.prepare('SELECT * FROM groups ORDER BY position').all() as Group[]).filter(
    (g) => g.id !== DESKTOP_GROUP_ID
  )
  const workspaces = db.prepare('SELECT * FROM workspaces ORDER BY position').all() as Workspace[]
  return groups.map((g) => ({
    ...g,
    workspaces: workspaces.filter((w) => w.groupId === g.id)
  }))
}

/** What the window shows: only the active Space's projects, so work and hobby never mix. */
export function getTree(): TreeGroup[] {
  const space = activeSpaceId()
  return getFullTree().flatMap((g) => {
    // An archived project is in no list of the window (the Archived view reads its own).
    const mine = g.workspaces.filter(
      (w) => w.archivedAt == null && ((w.spaceId ?? DEFAULT_SPACE_ID) === space || !w.spaceId)
    )
    // A group whose projects all live in another Space stays out of this one; an empty one stays.
    if (g.name !== FLAT_GROUP && g.workspaces.length > 0 && mine.length === 0) return []
    return [{ ...g, workspaces: mine }]
  })
}

export const DEFAULT_SPACE_ID = 'default'

export function listSpaces(): Space[] {
  return db.prepare('SELECT id, name, position FROM spaces ORDER BY position').all() as Space[]
}

/** The Space on screen, remembered across restarts (kv, main-owned). */
export function activeSpaceId(): string {
  const saved = kvGet('space.active')
  const all = listSpaces()
  if (saved && all.some((x) => x.id === saved)) return saved
  return all[0]?.id ?? DEFAULT_SPACE_ID
}

export function setActiveSpace(id: string): boolean {
  if (!listSpaces().some((x) => x.id === id)) return false
  kvSet('space.active', id)
  return true
}

export function createSpace(name: string): string {
  const id = randomUUID()
  db.prepare('INSERT INTO spaces (id, name, position) VALUES (?, ?, ?)').run(
    id,
    name.trim() || 'New workspace',
    (db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM spaces').get() as { p: number }).p
  )
  return id
}

export function renameSpace(id: string, name: string): boolean {
  const n = name.trim()
  if (!n) return false
  return db.prepare('UPDATE spaces SET name = ? WHERE id = ?').run(n, id).changes > 0
}

/** Deletes a Space; its projects move to the first one left (never deleted). The last one stays. */
export function deleteSpace(id: string): boolean {
  const rest = listSpaces().filter((x) => x.id !== id)
  if (rest.length === 0 || rest.length === listSpaces().length) return false
  db.transaction(() => {
    db.prepare('UPDATE workspaces SET spaceId = ? WHERE spaceId = ?').run(rest[0].id, id)
    db.prepare('DELETE FROM spaces WHERE id = ?').run(id)
  })()
  if (kvGet('space.active') === id) kvSet('space.active', rest[0].id)
  return true
}

export function assignSpace(workspaceId: string, spaceId: string): boolean {
  if (!listSpaces().some((x) => x.id === spaceId)) return false
  return (
    db.prepare('UPDATE workspaces SET spaceId = ? WHERE id = ?').run(spaceId, workspaceId).changes >
    0
  )
}

/** The workspaces (Spaces) and which one is on screen. */
export function spacesState(): { spaces: Space[]; active: string } {
  return { spaces: listSpaces(), active: activeSpaceId() }
}

/**
 * After any change to the workspaces (the window's menus and the agents' app_workspace alike):
 * every window reloads its tree and its workspace switcher.
 */
export function spacesChanged(): { spaces: Space[]; active: string } {
  broadcastToWindows('projects:changed', {})
  broadcastToWindows('spaces:changed', {})
  return spacesState()
}

/**
 * A board changed: every window showing it redraws, and so does a root project's board, which
 * aggregates its repos' cards.
 */
export function announceBoard(workspaceId: string | undefined): void {
  if (!workspaceId) return
  broadcastToWindows('board:changed', { workspaceId })
  const ws = getWorkspace(workspaceId)
  if (!ws?.path) return
  for (const root of db.prepare('SELECT * FROM workspaces').all() as Workspace[]) {
    if (isNestedPath(ws.path, root.path))
      broadcastToWindows('board:changed', { workspaceId: root.id })
  }
}

function cardOwner(id: string): string | undefined {
  return (
    db.prepare('SELECT workspaceId FROM cards WHERE id = ?').get(id) as
      { workspaceId: string } | undefined
  )?.workspaceId
}

/** Delete a board item and redraw every board that showed it (the board's ✕ and app_board_remove). */
export function removeCardAndTell(id: string): boolean {
  // Read the owner before the row goes away, or there is nothing left to name.
  const ws = cardOwner(id)
  removeCard(id)
  announceBoard(ws)
  return true
}

export function spaceOfWorkspace(workspaceId: string): string | undefined {
  // The no-project row belongs to no workspace (its chats carry their own spaceId). An old
  // migration stamped it 'default', so revealing it switched a WePush favorite's click to Default.
  if (workspaceId === DESKTOP_WORKSPACE_ID) return undefined
  const r = db.prepare('SELECT spaceId FROM workspaces WHERE id = ?').get(workspaceId) as
    { spaceId: string | null } | undefined
  return r?.spaceId ?? undefined
}

/** Switch to the Space a project lives in; true when that changed the Space on screen. */
export function revealSpaceOf(workspaceId: string): boolean {
  const want = spaceOfWorkspace(workspaceId)
  if (!want || want === activeSpaceId()) return false
  return setActiveSpace(want)
}

/** Put the workspace an app was made in on screen. True when that changed it. */
export function revealSpaceOfApp(spaceId: string | null): boolean {
  return !!spaceId && spaceId !== activeSpaceId() && setActiveSpace(spaceId)
}

/** Is this project in the Space on screen? (notifications, the Conductor list, counts). */
export function inActiveSpace(workspaceId: string): boolean {
  if (workspaceId === DESKTOP_WORKSPACE_ID) return true
  const row = db.prepare('SELECT spaceId FROM workspaces WHERE id = ?').get(workspaceId) as
    { spaceId: string | null } | undefined
  if (!row || !row.spaceId) return true
  return row.spaceId === activeSpaceId()
}

/**
 * Register a folder as a project, callable from anywhere in main (the agent's
 * clone tool, not just the create-workspace IPC). Lands it in the first real
 * group. Returns the new workspace id; the caller broadcasts so the sidebar
 * refreshes and can jump to it.
 */
export function addProjectWorkspace(name: string, path: string): string {
  const group = db
    .prepare('SELECT id FROM groups WHERE id != ? ORDER BY position LIMIT 1')
    .get(DESKTOP_GROUP_ID) as { id: string } | undefined
  if (!group) throw new Error('no group to add the project to')
  const id = randomUUID()
  db.prepare(
    "INSERT INTO workspaces (id, groupId, name, path, position, browserUrl, lastSessionId, kind, spaceId) VALUES (?, ?, ?, ?, ?, NULL, NULL, 'app', ?)"
  ).run(
    id,
    group.id,
    name,
    path,
    nextPosition('workspaces', ['groupId', group.id]),
    activeSpaceId()
  )
  return id
}

/** A workspace's kind ('browser' | 'app'), for picking its session partition. */
export function getWorkspaceKind(id: string): WorkspaceKind | undefined {
  const row = db.prepare('SELECT kind FROM workspaces WHERE id = ?').get(id) as
    { kind: WorkspaceKind } | undefined
  return row?.kind
}

// --- Companion event log ----------------------------------------------------

export interface ChatEventRow {
  chatId: string
  seq: number
  ts: number
  kind: string
  data: string
}

/**
 * The tail reads below are asked for every agent every few seconds (asks, states, the nudge gate), and
 * with 65 agents they scanned each chat's log again each time: 1.6 s of every 3.3 s of main's CPU on the
 * person's Mac (profile 2026-12-16 09:42). A chat's tail only changes when an event is written, so a
 * read is kept until then (writes are all in this file: append, clear). Also dropped after a minute,
 * for a chat deleted through its row's cascade.
 */
const tails = new TailCache<ChatEventRow>()
const touchTail = (chatId: string): void => tails.touch(chatId)
const cachedTail = (key: string, chatId: string, read: () => ChatEventRow[]): ChatEventRow[] =>
  tails.get(key, chatId, read)

/** Append one event; returns its seq. Serialised per chat by the transaction. */
export function appendChatEvent(chatId: string, kind: string, data: unknown): number {
  const run = db.transaction((): number => {
    const row = db
      .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM chat_events WHERE chatId = ?')
      .get(chatId) as { seq: number }
    db.prepare('INSERT INTO chat_events (chatId, seq, ts, kind, data) VALUES (?, ?, ?, ?, ?)').run(
      chatId,
      row.seq,
      Date.now(),
      kind,
      JSON.stringify(data)
    )
    touchTail(chatId)
    return row.seq
  })
  return run()
}

export function listChatEvents(chatId: string, afterSeq: number, limit = 500): ChatEventRow[] {
  return db
    .prepare(
      'SELECT chatId, seq, ts, kind, data FROM chat_events WHERE chatId = ? AND seq > ? ORDER BY seq LIMIT ?'
    )
    .all(chatId, afterSeq, limit) as ChatEventRow[]
}

/** The last `n` events of a chat, oldest first: for a glance at where it is, never the whole log. */
export function tailChatEvents(chatId: string, n: number): ChatEventRow[] {
  return cachedTail(`e|${chatId}|${n}`, chatId, () => readTailEvents(chatId, n))
}
function readTailEvents(chatId: string, n: number): ChatEventRow[] {
  const rows = db
    .prepare(
      // Old cleanup lines (shared/housekeeping-event.ts) are not what anybody said: left out.
      `SELECT chatId, seq, ts, kind, data FROM chat_events WHERE chatId = ? AND NOT (kind = 'assistant' AND instr(data, '"id":"cleanup-') > 0) ORDER BY seq DESC LIMIT ?`
    )
    .all(chatId, n) as ChatEventRow[]
  // A worker's agent_status call is read as its turn's last reply (shared/agent-status.ts).
  return foldStatusRows(rows.reverse())
}

/**
 * The last `n` messages of a chat (what the agent wrote and what it was told), oldest first: the
 * card's line and its "New instruction" note (shared/agent-card.ts). Tool rows are skipped so a
 * busy agent's last sentence is not pushed out by its tool calls.
 */
export function tailChatTexts(chatId: string, n: number): ChatEventRow[] {
  return cachedTail(`t|${chatId}|${n}`, chatId, () => readTailTexts(chatId, n))
}
function readTailTexts(chatId: string, n: number): ChatEventRow[] {
  const rows = db
    .prepare(
      "SELECT chatId, seq, ts, kind, data FROM chat_events WHERE chatId = ? AND (kind IN ('assistant', 'user') OR (kind = 'tool' AND instr(data, '\"agentStatus\"') > 0)) AND NOT (kind = 'assistant' AND instr(data, '\"id\":\"cleanup-') > 0) ORDER BY seq DESC LIMIT ?"
    )
    .all(chatId, n) as ChatEventRow[]
  // A worker's agent_status call is folded into its turn's last reply (shared/agent-status.ts):
  // the ask card, the state and the nudge gate read the call first, the words as a fallback.
  return foldStatusRows(rows.reverse())
}

/** A chat's unsent text, or '' when its composer is empty. */
export function chatDraft(chatId: string): string {
  return (
    (
      db.prepare('SELECT text FROM drafts WHERE chatId = ?').get(chatId) as
        { text: string } | undefined
    )?.text ?? ''
  )
}

/** Keep (or, when empty, drop) a chat's unsent text. False for a chat that is gone. */
export function setChatDraft(chatId: string, text: string): boolean {
  if (!text) {
    db.prepare('DELETE FROM drafts WHERE chatId = ?').run(chatId)
    return true
  }
  if (!db.prepare('SELECT 1 FROM chats WHERE id = ?').get(chatId)) return false
  db.prepare(
    `INSERT INTO drafts (chatId, text, updatedAt) VALUES (?, ?, ?)
     ON CONFLICT(chatId) DO UPDATE SET text = excluded.text, updatedAt = excluded.updatedAt`
  ).run(chatId, text, Date.now())
  return true
}

/** When the event with this number was written, to tell one log from the next. */
export function chatEventTs(chatId: string, seq: number): number | undefined {
  return (
    db.prepare('SELECT ts FROM chat_events WHERE chatId = ? AND seq = ?').get(chatId, seq) as
      { ts: number } | undefined
  )?.ts
}

/**
 * Told whenever conversations are emptied, whichever way that happened. The
 * companion log listens: it holds recent events in memory, and a phone holds
 * its own copy, and neither may outlive what the database just dropped.
 */
const clearedListeners: ((chatIds: string[]) => void)[] = []
export function onChatsCleared(cb: (chatIds: string[]) => void): void {
  clearedListeners.push(cb)
}
function tellCleared(chatIds: string[]): void {
  for (const cb of clearedListeners) {
    try {
      cb(chatIds)
    } catch {
      // a listener's trouble is not a reason to fail the clear
    }
  }
}

export function chatEventCount(chatId: string): number {
  return (
    db.prepare('SELECT COUNT(*) AS n FROM chat_events WHERE chatId = ?').get(chatId) as {
      n: number
    }
  ).n
}

export function lastChatEventSeq(chatId: string): number {
  return (
    db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM chat_events WHERE chatId = ?')
      .get(chatId) as {
      s: number
    }
  ).s
}

/**
 * A chat's saved transcript as stored: its own table, or (for a chat with
 * nothing saved yet) the '[]' its row was made with. Null for no such chat.
 */
export function chatData(chatId: string): string | null {
  const incremental = readTranscript(chatId)
  if (incremental !== undefined) return incremental
  const own = db.prepare('SELECT data FROM chat_data WHERE id = ?').get(chatId) as
    { data: string } | undefined
  if (own) return own.data
  const row = db.prepare('SELECT data FROM chats WHERE id = ?').get(chatId) as
    { data: string } | undefined
  return row ? row.data || '[]' : null
}

/** The renderer's saved transcript, parsed. [] when missing or unreadable. */
export function loadChatItems(chatId: string): unknown[] {
  const data = chatData(chatId)
  if (data === null) return []
  try {
    const parsed = JSON.parse(data)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * Append renderer-shaped items to a saved transcript. Used for turns that ran
 * with no window open, so the desktop still shows them when it comes back.
 */
export function appendChatItems(chatId: string, items: unknown[]): Promise<void> {
  if (!items.length) return Promise.resolve()
  return transcriptRequest('append', chatId, items)
    .then(() => {
      db.prepare('UPDATE chats SET updatedAt=? WHERE id=?').run(Date.now(), chatId)
      broadcastToWindows('chat:appended', { chatId })
    })
    .catch((error) => {
      console.error('Transcript append failed', error)
      throw error
    })
}

/** What the person sent from this Mac, as the log kept it (shared/lost-sends.ts). */
function sentLog(chatId: string): SentMessage[] {
  const rows = db
    .prepare("SELECT seq, ts, data FROM chat_events WHERE chatId=? AND kind='user' ORDER BY seq")
    .all(chatId) as { seq: number; ts: number; data: string }[]
  return rows.flatMap(({ seq, ts, data }) => {
    const e = JSON.parse(data)
    if (e.from !== 'desktop' || e.source || e.via) return []
    return [{ seq, ts, id: e.id, text: e.text ?? '', imageCount: e.images?.length, replyTo: e.replyTo }]
  })
}

/** The tool calls and replies the log has just before and after an event, nearest first. */
function logAround(chatId: string, seq: number): { before: LogMark[]; after: LogMark[] } {
  const marks = (rows: unknown[]): LogMark[] =>
    (rows as { kind: string; data: string }[]).map(({ kind, data }) => {
      const e = JSON.parse(data)
      return kind === 'tool' ? { tool: e.id } : { said: e.text ?? '' }
    })
  const near = (cmp: '<' | '>', dir: 'DESC' | 'ASC'): LogMark[] =>
    marks(
      db
        .prepare(
          `SELECT kind, data FROM chat_events WHERE chatId=? AND seq ${cmp} ? AND kind IN ('tool','assistant')
           ORDER BY seq ${dir} LIMIT 4`
        )
        .all(chatId, seq)
    )
  return { before: near('<', 'DESC'), after: near('>', 'ASC') }
}

export interface ChatRow {
  id: string
  workspaceId: string
  title: string | null
  /**
   * The resumable session id for whichever backend owns this chat: a Claude
   * session id, or a Codex thread id. The column keeps its original name — a
   * rename would touch every reader for no behavioural gain — so `provider`
   * below is what says how to read it.
   */
  claudeSessionId: string | null
  provider: AgentProvider
  updatedAt: number
  pinned: number
  /** When it was pinned — fixes the Pinned list's order; null while unpinned. */
  pinnedAt: number | null
  cwd: string | null
  /** 1 for a chat that is deleted when it ends and never reaches the phone. */
  incognito?: number
  /** Favorites (shared/favorites.ts): 0 no, 1 starred by hand, 2 added by the daily sweep. */
  favorite?: number
  favoriteAt?: number | null
  /** The workspace (Space) a no-project chat lives in; read by listAllChats only. */
  spaceId?: string | null
  /** When it was archived (chat-archive.ts); null while it is in the lists. */
  archivedAt?: number | null
}

export function getChat(chatId: string): ChatRow | undefined {
  const row = stmt(
    'SELECT id, workspaceId, title, claudeSessionId, provider, updatedAt, pinned, pinnedAt, cwd, incognito, favorite, favoriteAt, archivedAt FROM chats WHERE id = ?'
  ).get(chatId) as ChatRow | undefined
  return row ? { ...row, provider: toProvider(row.provider) } : undefined
}

/**
 * Which backend a chat runs on.
 *
 * An unset column has two quite different meanings, and getting them the wrong
 * way round breaks a chat. A chat that already holds a session id but no
 * provider predates the column, so that id can only be a Claude session — and
 * handing it to Codex would silently lose the conversation. A chat with neither
 * has never run, so it belongs to whatever the app is currently set to, which is
 * what makes a new chat started from the phone honour the picker on the Mac.
 */
export function getChatProvider(chatId: string): AgentProvider {
  const row = stmt('SELECT provider, claudeSessionId FROM chats WHERE id = ?').get(chatId) as
    { provider: string | null; claudeSessionId: string | null } | undefined
  if (row?.provider) return toProvider(row.provider)
  if (row?.claudeSessionId) return 'claude'
  return toProvider(kvGet('cove.provider'))
}

/**
 * Record which backend a chat is running on, alongside the session id it just
 * produced. The two belong together: a session id is only resumable by the
 * backend that issued it, so writing one without the other leaves a chat that
 * tries to resume a Codex thread with `claude --resume`.
 */
/** The model this conversation runs on; null means the app's default. */
export function getChatModel(chatId: string): string | null {
  const row = db.prepare('SELECT model FROM chats WHERE id = ?').get(chatId) as
    { model: string | null } | undefined
  return row?.model ?? null
}

export function setChatModel(chatId: string, model: string | null): void {
  const before = getChatModel(chatId)
  db.prepare('UPDATE chats SET model = ? WHERE id = ?').run(model || null, chatId)
  // Auto keeps what the chat ran before (one already under way stays on it), and its pick goes with it.
  if (isAutoModel(before) === isAutoModel(model)) return
  kvDel(AUTO_PICK_KEY + chatId)
  if (isAutoModel(model)) kvSet(AUTO_FROM_KEY + chatId, before ?? '')
  else kvDel(AUTO_FROM_KEY + chatId)
}

/** A duplicate goes on as the original does: its model, and on Auto what Auto picked for it. */
export function copyChatModel(from: string, to: string): void {
  const model = getChatModel(from)
  if (model) setChatModel(to, model)
  for (const key of [AUTO_PICK_KEY, AUTO_FROM_KEY]) {
    const v = kvGet(key + from)
    if (v) kvSet(key + to, v)
  }
}

export function setChatProvider(chatId: string, provider: AgentProvider): void {
  db.prepare('UPDATE chats SET provider = ? WHERE id = ?').run(provider, chatId)
}

function readAgentSessions(chatId: string): AgentSessions {
  const row = db.prepare('SELECT agentSessions FROM chats WHERE id = ?').get(chatId) as
    { agentSessions: string | null } | undefined
  try {
    return row?.agentSessions ? (JSON.parse(row.agentSessions) as AgentSessions) : {}
  } catch {
    return {}
  }
}

function writeAgentSessions(chatId: string, v: AgentSessions): void {
  db.prepare('UPDATE chats SET agentSessions = ? WHERE id = ?').run(JSON.stringify(v), chatId)
}

/**
 * The chat moves to another agent. The session of the one it leaves is kept
 * with how far the conversation had got; the one it moves to gets its own
 * session back if it ran this chat before (null when it did not), and is to be
 * told only what it missed since (takeCatchUp), not the whole conversation.
 */
export function swapAgentSession(chatId: string, to: AgentProvider): string | null {
  const row = db
    .prepare('SELECT provider, claudeSessionId, model FROM chats WHERE id = ?')
    .get(chatId) as
    { provider: string | null; claudeSessionId: string | null; model: string | null } | undefined
  if (!row) return null
  const from = row.provider ? toProvider(row.provider) : null
  let items = 0
  try {
    items = from && from !== to && row.claudeSessionId ? loadChatItems(chatId).length : 0
  } catch {
    items = 0
  }
  const { next, back, model } = swapSessions(
    readAgentSessions(chatId),
    from,
    to,
    row.claudeSessionId,
    items,
    row.model
  )
  writeAgentSessions(chatId, next)
  // The model pick belongs to the agent: "opus" means nothing to Codex. The one
  // it had when it last ran this chat comes back; a newcomer starts on its own
  // default. (A switch to the same agent changes nothing.) Written straight, not as a pick by hand:
  // what Auto picked for Claude waits for the chat to come back (setChatModel would forget it).
  if (from !== to) db.prepare('UPDATE chats SET model = ? WHERE id = ?').run(model, chatId)
  return back
}

/** Where what the returning agent missed starts, once; null when there is nothing to catch up on. */
export function takeCatchUp(chatId: string): number | null {
  const v = readAgentSessions(chatId)
  if (v.catchUpFrom === undefined) return null
  const from = v.catchUpFrom
  delete v.catchUpFrom
  writeAgentSessions(chatId, v)
  return from
}

/**
 * The session an agent switched back to resumes, once, at its next start. Only
 * right after a switch: a window that starts a chat fresh on purpose (it was
 * cleared) is not given an old thread.
 */
export function takeResumeNext(chatId: string): string | null {
  const v = readAgentSessions(chatId)
  if (!v.resumeNext) return null
  const id = v.resumeNext
  delete v.resumeNext
  writeAgentSessions(chatId, v)
  return id
}

export function setChatPinned(chatId: string, pinned: boolean): void {
  // pinnedAt fixes the Pinned list's order at the moment of pinning, not
  // whenever the chat next updates — otherwise pinning it again later would
  // silently reshuffle the list the same way un-timestamped pins used to.
  db.prepare('UPDATE chats SET pinned = ?, pinnedAt = ? WHERE id = ?').run(
    pinned ? 1 : 0,
    pinned ? Date.now() : null,
    chatId
  )
}

/** Pin a chat so it sits right below another pinned one (the list is newest first). */
export function setChatPinnedAfter(chatId: string, afterChatId: string): void {
  const at = getChat(afterChatId)?.pinnedAt ?? Date.now()
  db.prepare('UPDATE chats SET pinned = 1, pinnedAt = ? WHERE id = ?').run(at - 1, chatId)
}

/**
 * Put the Pinned list in the order given, top first. The list is sorted by
 * pinnedAt, newest first, so reordering is rewriting those stamps in
 * descending order — the phone sorts the same way and follows along.
 */
export function reorderPinned(chatIds: string[]): void {
  const base = Date.now()
  const stamp = db.prepare('UPDATE chats SET pinnedAt = ? WHERE id = ? AND pinned = 1')
  db.transaction(() => {
    chatIds.forEach((id, i) => stamp.run(base - i, id))
  })()
}

/**
 * Where a conversation actually works: its own worktree when it has one, the
 * project otherwise. Files created by a chat on a worktree live there and
 * nowhere else, so anything that lists or reads files for a chat has to root
 * here rather than on the project, or it shows main and the work is invisible.
 */
/** The chat working in this copy of a project, if there is one. */
export function chatIdByCwd(cwd: string): string | null {
  const row = db.prepare('SELECT id FROM chats WHERE cwd = ? LIMIT 1').get(cwd) as
    { id: string } | undefined
  return row?.id ?? null
}

/** Give a chat its own copy of the project. Used when a branch is cut for it. */
export function setChatCwd(chatId: string, cwd: string | null): void {
  db.prepare('UPDATE chats SET cwd = ? WHERE id = ?').run(cwd, chatId)
}

export function chatCwd(chatId: string): string | undefined {
  const chat = getChat(chatId)
  if (!chat) return undefined
  return chat.cwd ?? getWorkspacePath(chat.workspaceId)
}

/**
 * Every conversation in which a word was said, by the user or the agent, most
 * recently mentioned first. Unlike searchChats this is not cut off by how
 * often a few recent chats say it: finding "the one where we talked about X"
 * has to reach the old ones too.
 */
export function chatsMentioning(word: string, limit = 300): string[] {
  const q = word.trim()
  if (!q) return []
  const rows = db
    .prepare(
      `SELECT e.chatId, MAX(e.ts) AS ts FROM chat_events e
       WHERE e.kind IN ('user', 'assistant') AND e.data LIKE ? ESCAPE '\\'
       GROUP BY e.chatId ORDER BY ts DESC LIMIT ?`
    )
    .all(`%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`, limit) as { chatId: string }[]
  return rows.map((r) => r.chatId)
}

/**
 * Messages that mention `query`, newest first — what the phone's search box
 * shows. Only what people and the agent said; tool noise stays out.
 */
export function searchChats(
  query: string,
  limit = 30
): {
  chatId: string
  workspaceId: string
  title: string | null
  ts: number
  role: 'user' | 'assistant'
  snippet: string
}[] {
  const q = query.trim()
  if (!q) return []
  const rows = db
    .prepare(
      `SELECT e.chatId, c.workspaceId, c.title, e.ts, e.kind, e.data
       FROM chat_events e JOIN chats c ON c.id = e.chatId
       WHERE e.kind IN ('user', 'assistant') AND e.data LIKE ? ESCAPE '\\'
       ORDER BY e.ts DESC LIMIT ?`
    )
    .all(`%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`, limit * 3) as {
    chatId: string
    workspaceId: string
    title: string | null
    ts: number
    kind: 'user' | 'assistant'
    data: string
  }[]
  const out: ReturnType<typeof searchChats> = []
  const seen = new Set<string>()
  for (const r of rows) {
    let text = ''
    try {
      text = String((JSON.parse(r.data) as { text?: string }).text ?? '')
    } catch {
      continue
    }
    const at = text.toLowerCase().indexOf(q.toLowerCase())
    if (at < 0) continue
    // One hit per chat per role keeps the list a list of conversations, not lines.
    const key = r.chatId + ':' + r.kind
    if (seen.has(key)) continue
    seen.add(key)
    const start = Math.max(0, at - 40)
    const snippet =
      (start > 0 ? '…' : '') +
      text.slice(start, at + q.length + 80).replace(/\s+/g, ' ') +
      (at + q.length + 80 < text.length ? '…' : '')
    out.push({
      chatId: r.chatId,
      workspaceId: r.workspaceId,
      title: r.title,
      ts: r.ts,
      role: r.kind,
      snippet
    })
    if (out.length >= limit) break
  }
  return out
}

export function listAllChats(): ChatRow[] {
  return (
    db
      .prepare(
        'SELECT id, workspaceId, title, claudeSessionId, provider, updatedAt, pinned, pinnedAt, cwd, incognito, favorite, favoriteAt, spaceId, archivedAt FROM chats ORDER BY workspaceId, pinned DESC, position ASC, updatedAt ASC'
      )
      .all() as ChatRow[]
  ).map((row) => ({ ...row, provider: toProvider(row.provider) }))
}

/** Chats that work in an agent copy (`…/.worktrees/<name>`), for the disk sweep. */
export function agentFolderOwners(): {
  id: string
  cwd: string
  title: string
  ticketNumber: number | null
  conductorClosedAt: number | null
  updatedAt: number
}[] {
  return db
    .prepare(
      "SELECT id, cwd, title, ticketNumber, conductorClosedAt, updatedAt FROM chats WHERE cwd LIKE '%/.worktrees/%'"
    )
    .all() as never
}

/**
 * Whether the agent wrote this exact text in one of its replies in a chat.
 * Looked up in the stored event as it is written there, so no reply is parsed.
 */
export function agentSaidInChat(chatId: string, text: string): boolean {
  const needle = JSON.stringify(text).slice(1, -1)
  if (!needle) return false
  return !!db
    .prepare(
      "SELECT 1 FROM chat_events WHERE chatId = ? AND kind = 'assistant' AND instr(data, ?) > 0 LIMIT 1"
    )
    .get(chatId, needle)
}

/** The texts of the last few messages of a chat (newest first), for finding the pictures in them. */
export function recentChatTexts(chatId: string, n: number): string[] {
  const rows = db
    .prepare(
      "SELECT data FROM chat_events WHERE chatId = ? AND kind IN ('assistant', 'user') ORDER BY seq DESC LIMIT ?"
    )
    .all(chatId, n) as { data: string }[]
  return rows.map((r) => {
    try {
      return String((JSON.parse(r.data) as { text?: string }).text ?? '')
    } catch {
      return ''
    }
  })
}

/** The last thing said in a chat, from the companion log, for list rows. */
/**
 * The first thing the person (or the Conductor, for a worker) wrote in a conversation: its brief.
 * Superagent's own notices are skipped. At most 1500 characters; null when nothing was written.
 */
export function firstUserText(chatId: string): string | null {
  const rows = db
    .prepare("SELECT data FROM chat_events WHERE chatId = ? AND kind = 'user' ORDER BY seq LIMIT 4")
    .all(chatId) as { data: string }[]
  for (const row of rows) {
    try {
      const d = JSON.parse(row.data) as { text?: string; source?: string; system?: boolean }
      if (d.system || d.source === 'superagent') continue
      const text = String(d.text ?? '').trim()
      if (text) return text.slice(0, 1500)
    } catch {
      // a broken row says nothing
    }
  }
  return null
}

export function lastChatPreview(chatId: string): string | null {
  // The newest few, so a notice reads as its line and a quiet check-in is not the last words
  // (shared/quiet-turns.ts).
  const rows = (
    stmt(
      "SELECT kind, ts, data FROM chat_events WHERE chatId = ? AND kind IN ('assistant', 'user') ORDER BY seq DESC LIMIT 24"
    ).all(chatId) as { kind: string; ts: number; data: string }[]
  ).reverse()
  const view = rows.map((r): QuietRow => {
    try {
      const d = JSON.parse(r.data) as { text?: string; source?: string }
      return {
        role: r.kind as 'user' | 'assistant',
        text: String(d.text ?? ''),
        source: d.source,
        at: r.ts
      }
    } catch {
      return { role: 'other' }
    }
  })
  return lastVisibleText(view, (ms) =>
    new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  )
}

/**
 * Put a conversation somewhere else in its project's list.
 *
 * The order was whatever order they were made in, and there was no way to
 * change it — so the conversation you are living in sat wherever it happened to
 * land, under three you finished last week. Positions are renumbered from the
 * new arrangement rather than nudged, so no amount of dragging drifts them
 * apart.
 */
/**
 * Empty a conversation without deleting it.
 *
 * A conversation is stored twice: as one blob the window reads (`chats.data`)
 * and as numbered events the phone catches up from (`chat_events`). Clearing
 * has to do BOTH — the window's own clear only ever emptied the blob, so the
 * transcript came back the moment a phone replayed it, and the 4,000 rows that
 * were actually taking the space stayed exactly where they were.
 *
 * Everything else about the conversation survives: its title, its place in the
 * list, its copy of the project if it has one, and the agent it runs on. Only
 * what was said goes, and the session with it — the next message starts fresh,
 * on the same backend. (`provider` deliberately stays: emptying a transcript is
 * not a reason to move the conversation to a different agent.)
 */
export function clearChat(chatId: string): void {
  void transcriptRequest('clear', chatId).catch(console.error)
  const now = Date.now()
  db.transaction(() => {
    db.prepare('DELETE FROM chat_events WHERE chatId = ?').run(chatId)
    touchTail(chatId)
    db.prepare('DELETE FROM chat_data WHERE id = ?').run(chatId)
    db.prepare(
      "UPDATE chats SET data = '[]', claudeSessionId = NULL, agentSessions = NULL, updatedAt = ? WHERE id = ?"
    ).run(now, chatId)
  })()
  tellCleared([chatId])
}

/** Same as clearChat, for every chat in a project at once — Settings' storage
 *  breakdown offers this per-project, since that is the unit someone actually
 *  thinks in when they are looking to free up space. */
export function clearWorkspaceChats(workspaceId: string): string[] {
  const ids = (
    db.prepare('SELECT id FROM chats WHERE workspaceId = ?').all(workspaceId) as { id: string }[]
  ).map((r) => r.id)
  const now = Date.now()
  db.transaction(() => {
    db.prepare(
      'DELETE FROM chat_events WHERE chatId IN (SELECT id FROM chats WHERE workspaceId = ?)'
    ).run(workspaceId)
    tails.touchAll()
    db.prepare(
      'DELETE FROM chat_data WHERE id IN (SELECT id FROM chats WHERE workspaceId = ?)'
    ).run(workspaceId)
    db.prepare(
      "UPDATE chats SET data = '[]', claudeSessionId = NULL, agentSessions = NULL, updatedAt = ? WHERE workspaceId = ?"
    ).run(now, workspaceId)
  })()
  for (const id of ids) void transcriptRequest('clear', id).catch(console.error)
  tellCleared(ids)
  return ids
}

/**
 * Conversation storage by project, largest first — chat_events (the phone's
 * replay log) is usually the real bulk of it, not the data blob the window
 * reads, so both are summed. Attachments aren't split out here: they're keyed
 * by message id with no cheap path back to a project, and small next to a
 * long conversation's own event log.
 */
export function storageByProject(): {
  workspaceId: string
  name: string
  bytes: number
  chatCount: number
}[] {
  const chatRows = db
    .prepare(
      `SELECT c.workspaceId AS workspaceId, w.name AS name, COUNT(*) AS chatCount,
              COALESCE(SUM(LENGTH(d.data)), 0) AS bytes
         FROM chats c JOIN workspaces w ON w.id = c.workspaceId
         LEFT JOIN chat_data d ON d.id = c.id
        GROUP BY c.workspaceId`
    )
    .all() as { workspaceId: string; name: string; chatCount: number; bytes: number }[]
  const eventBytes = new Map(
    (
      db
        .prepare(
          `SELECT c.workspaceId AS workspaceId, COALESCE(SUM(LENGTH(e.data)), 0) AS bytes
             FROM chat_events e JOIN chats c ON c.id = e.chatId
            GROUP BY c.workspaceId`
        )
        .all() as { workspaceId: string; bytes: number }[]
    ).map((r) => [r.workspaceId, r.bytes] as const)
  )
  return chatRows
    .map((r) => ({ ...r, bytes: r.bytes + (eventBytes.get(r.workspaceId) ?? 0) }))
    .filter((r) => r.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes)
}

export function moveChat(chatId: string, toIndex: number): void {
  const chat = db.prepare('SELECT workspaceId FROM chats WHERE id = ?').get(chatId) as
    { workspaceId: string } | undefined
  if (!chat) return
  const ids = (
    db
      .prepare('SELECT id FROM chats WHERE workspaceId = ? ORDER BY position ASC, updatedAt ASC')
      .all(chat.workspaceId) as { id: string }[]
  ).map((r) => r.id)
  const from = ids.indexOf(chatId)
  if (from < 0) return
  ids.splice(from, 1)
  ids.splice(Math.max(0, Math.min(toIndex, ids.length)), 0, chatId)
  const write = db.prepare('UPDATE chats SET position = ? WHERE id = ?')
  db.transaction(() => ids.forEach((id, i) => write.run(i, id)))()
}

/**
 * Take a conversation out of its project and into Chats (or any workspace).
 *
 * The agent's own session is tied to the folder it ran in — resuming it
 * somewhere else finds nothing — so the session id is dropped and the context
 * marked lost, which is what the window already does when a chat changes
 * agent: the transcript stays, and the caller marks the context lost so the
 * next message hands the new session the conversation so far. A chat running in its own worktree keeps its branch,
 * and so stays where it is.
 */
export function moveChatToWorkspace(chatId: string, toWorkspaceId: string): boolean {
  const chat = getChat(chatId)
  if (!chat || chat.workspaceId === toWorkspaceId) return false
  if (chat.cwd && inWorktree(chat.cwd)) return false
  const position =
    ((
      db
        .prepare('SELECT COALESCE(MAX(position), -1) AS p FROM chats WHERE workspaceId = ?')
        .get(toWorkspaceId) as { p: number }
    ).p ?? -1) + 1
  db.prepare('UPDATE chats SET workspaceId = ?, cwd = NULL, position = ? WHERE id = ?').run(
    toWorkspaceId,
    position,
    chatId
  )
  clearChatSession(chatId)
  // The other agents' threads ran in the old folder; they cannot be resumed here.
  db.prepare('UPDATE chats SET agentSessions = NULL WHERE id = ?').run(chatId)
  return true
}

/**
 * Put a chat in another workspace (Space). A loose chat (the shared Chats home)
 * only changes its own `spaceId`: same folder, same session, so a running agent
 * keeps running. A chat inside a project leaves it for the other workspace's
 * Chats (as "Move to Chats" does); one in its own worktree stays with its project.
 */
export function spaceOfChat(chatId: string): string {
  const r = db.prepare('SELECT workspaceId, spaceId FROM chats WHERE id = ?').get(chatId) as
    { workspaceId: string; spaceId: string | null } | undefined
  if (!r) return activeSpaceId()
  if (r.workspaceId === DESKTOP_WORKSPACE_ID) return r.spaceId ?? activeSpaceId()
  return spaceOfWorkspace(r.workspaceId) ?? activeSpaceId()
}

export function moveChatToSpace(chatId: string, toSpaceId: string): boolean {
  const chat = getChat(chatId)
  if (!chat || !listSpaces().some((x) => x.id === toSpaceId)) return false
  if (chat.workspaceId !== DESKTOP_WORKSPACE_ID) {
    if (!moveChatToWorkspace(chatId, DESKTOP_WORKSPACE_ID)) return false
  }
  return db.prepare('UPDATE chats SET spaceId = ? WHERE id = ?').run(toSpaceId, chatId).changes > 0
}

export function isIncognitoChat(chatId: string): boolean {
  const row = db.prepare('SELECT incognito FROM chats WHERE id = ?').get(chatId) as
    { incognito: number } | undefined
  return row?.incognito === 1
}

const LEFTOVER_KEY = 'incognito.leftovers'
interface Leftover {
  provider: string
  id: string
}

/**
 * Delete every incognito chat, and the agents' own logs of them. Run when
 * Superagent quits and again when it starts (a crash skips the first). The
 * sessions are written down first, because an agent that is still shutting
 * down can write its log once more after this ran; the next start removes
 * those too.
 */
export function purgeIncognitoChats(homes: SessionHomes): number {
  const rows = db
    .prepare('SELECT id, provider, claudeSessionId FROM chats WHERE incognito = 1')
    .all() as { id: string; provider: string | null; claudeSessionId: string | null }[]
  if (!rows.length) return 0
  let left: Leftover[] = []
  try {
    left = JSON.parse(kvGet(LEFTOVER_KEY) ?? '[]') as Leftover[]
  } catch {
    left = []
  }
  for (const r of rows) {
    if (!r.claudeSessionId) continue
    const provider = r.provider ?? 'claude'
    forgetAgentSession(provider, r.claudeSessionId, homes)
    left.push({ provider, id: r.claudeSessionId })
  }
  kvSet(LEFTOVER_KEY, JSON.stringify(left.slice(-200)))
  for (const r of rows) deleteChat(r.id)
  return rows.length
}

/** Called once at start-up, after a purge: the leftovers' logs are gone for good. */
export function clearIncognitoLeftovers(homes: SessionHomes): void {
  let left: Leftover[] = []
  try {
    left = JSON.parse(kvGet(LEFTOVER_KEY) ?? '[]') as Leftover[]
  } catch {
    left = []
  }
  for (const l of left) forgetAgentSession(l.provider, l.id, homes)
  kvDel(LEFTOVER_KEY)
}

export function deleteChat(chatId: string): void {
  // An incognito chat takes the agent's own log of its session with it.
  const gone = db
    .prepare('SELECT incognito, provider, claudeSessionId FROM chats WHERE id = ?')
    .get(chatId) as
    { incognito: number; provider: string | null; claudeSessionId: string | null } | undefined
  if (gone?.incognito === 1 && gone.claudeSessionId)
    forgetAgentSession(
      gone.provider ?? 'claude',
      gone.claudeSessionId,
      sessionHomes(app.getPath('userData'))
    )
  void transcriptRequest('clear', chatId).catch(console.error)
  deskGone(chatId)
  db.prepare('DELETE FROM chats WHERE id = ?').run(chatId)
  db.prepare('DELETE FROM chat_data WHERE id = ?').run(chatId)
  kvDel(pendingKey(chatId))
  kvDel(nowKey(chatId))
}

/**
 * Remember the resumable session for a chat (the renderer does this for its own).
 * `provider` stamps which backend issued the id, so a later resume uses the right
 * CLI; omitting it leaves whatever was there, for callers that only know the id.
 */
/**
 * Forget the session a conversation was resuming.
 *
 * Moving a chat between agents has to: the id belongs to the one being left and
 * the incoming one has never heard of it. Handing it over is how a conversation
 * ends up asking `claude --resume` for a Codex thread.
 */
export function clearChatSession(chatId: string): void {
  db.prepare('UPDATE chats SET claudeSessionId = NULL WHERE id = ?').run(chatId)
}

export function setChatSession(
  chatId: string,
  claudeSessionId: string,
  provider?: AgentProvider
): void {
  if (provider) {
    db.prepare('UPDATE chats SET claudeSessionId = ?, provider = ? WHERE id = ?').run(
      claudeSessionId,
      provider,
      chatId
    )
    return
  }
  db.prepare('UPDATE chats SET claudeSessionId = ? WHERE id = ?').run(claudeSessionId, chatId)
}

export function setChatTitle(chatId: string, title: string): void {
  db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(title, chatId)
}

/** The chat a claude session belongs to (sessions are recorded on their chat rows). */
export function getChatIdBySession(sessionId: string): string | undefined {
  const row = db
    .prepare('SELECT id FROM chats WHERE claudeSessionId = ? LIMIT 1')
    .get(sessionId) as { id: string } | undefined
  return row?.id
}

/** A new, empty chat at the end of a project's list. Returns its id. */
export function createChat(workspaceId: string, cwd?: string, incognito = false): string {
  const id = randomUUID()
  const next =
    ((
      db.prepare('SELECT MAX(position) AS p FROM chats WHERE workspaceId = ?').get(workspaceId) as
        { p: number | null } | undefined
    )?.p ?? -1) + 1
  // A conversation's agent is decided when it is made, and written down.
  //
  // It used to be worked out lazily from the app's current default, which meant
  // moving ONE conversation to Codex silently moved every other conversation
  // that had never run — including ones made weeks earlier. They are supposed to
  // be independent; a per-chat choice must not reach into other chats.
  db.prepare(
    'INSERT INTO chats (id, workspaceId, title, claudeSessionId, position, updatedAt, data, cwd, provider, incognito, spaceId) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    id,
    workspaceId,
    incognito ? 'Incognito chat' : null,
    next,
    Date.now(),
    '[]',
    cwd ?? null,
    toProvider(kvGet('cove.provider')),
    incognito ? 1 : 0,
    activeSpaceId()
  )
  return id
}

/** A project's name in the sidebar. The folder on disk keeps its own. */
export function renameWorkspace(id: string, name: string): boolean {
  const n = name.trim()
  if (!n || !getWorkspace(id)) return false
  db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(n, id)
  return true
}

export function getWorkspace(id: string): Workspace | undefined {
  return db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as Workspace | undefined
}

let kvWatcher: ((key: string) => void) | null = null
/** Told whenever the window mirrors a setting (the companion watches the splits). */
export function watchKv(fn: (key: string) => void): void {
  kvWatcher = fn
}

/** A mirrored renderer setting (localStorage → kv), or undefined. */
export function kvGet(key: string): string | undefined {
  const row = stmt('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value
}

/** Every mirrored setting whose key starts with this, as key → value. */
export function kvByPrefix(prefix: string): Map<string, string> {
  const rows = db
    .prepare('SELECT key, value FROM kv WHERE substr(key, 1, ?) = ?')
    .all(prefix.length, prefix) as { key: string; value: string }[]
  return new Map(rows.map((r) => [r.key, r.value]))
}

export function kvDel(key: string): void {
  db.prepare('DELETE FROM kv WHERE key = ?').run(key)
}

const pendingKey = (chatId: string): string => `pendingBranch:${chatId}`
/** The one line a chat shows in the sidebar as what it is at (see shared/chat-now.ts). */
const nowKey = (chatId: string): string => `chatNow:${chatId}`

/**
 * A chat that will cut its own copy of the project on its first message.
 *
 * This is the only thing separating a new conversation from the one that lives
 * in the project folder: both have no cwd, and only this says which is which.
 * The window has always drawn the distinction, in localStorage — which the
 * companion cannot read, so the phone branched every chat without a cwd,
 * including the folder's own. Sending a message there moved the conversation
 * out from under the project row and left an empty chat in its place, which
 * read as "writing a message created a second chat". The mirror in main.tsx
 * puts every localStorage write in kv, so holding it here means both clients
 * read one rule rather than two that disagree.
 */
export function isPendingBranch(chatId: string): boolean {
  return kvGet(pendingKey(chatId)) === '1'
}

export function markPendingBranch(chatId: string): void {
  kvSet(pendingKey(chatId), '1')
}

/**
 * Claim the flag, if it is there to claim. Taking it first is what stops two
 * messages racing into two branches for one chat — the window does the same.
 */
export function takePendingBranch(chatId: string): boolean {
  if (!isPendingBranch(chatId)) return false
  kvDel(pendingKey(chatId))
  return true
}

/** Hold a message here until the chat's current turn ends, then it is sent. */
export function addQueuedSend(chatId: string, text: string): string {
  const id = randomUUID()
  db.prepare('INSERT INTO queued_sends (id, chatId, text, createdAt) VALUES (?, ?, ?, ?)').run(
    id,
    chatId,
    text,
    Date.now()
  )
  return id
}

export function cancelQueuedSend(chatId: string, id: string): boolean {
  return (
    db.prepare('DELETE FROM queued_sends WHERE id = ? AND chatId = ?').run(id, chatId).changes > 0
  )
}

/** How many messages wait to be sent to this chat after its turn (read only). */
export function countQueuedSends(chatId: string): number {
  return (
    db.prepare('SELECT COUNT(*) AS n FROM queued_sends WHERE chatId = ?').get(chatId) as {
      n: number
    }
  ).n
}

/** Claim every message waiting on this chat, oldest first, to send now. */
export function takeQueuedSends(chatId: string): { id: string; text: string }[] {
  const rows = db
    .prepare('SELECT id, text FROM queued_sends WHERE chatId = ? ORDER BY createdAt ASC')
    .all(chatId) as { id: string; text: string }[]
  if (rows.length) db.prepare('DELETE FROM queued_sends WHERE chatId = ?').run(chatId)
  return rows
}

export function kvSet(key: string, value: string): void {
  db.prepare(
    'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value)
}

/**
 * The workspace a chat belongs to. Per-chat browser panes are keyed by chat id,
 * so main needs this to derive a chat pane's session partition (which stays
 * per-project, so logins are shared across a project's chats).
 */
export function getChatWorkspace(chatId: string): string | undefined {
  const row = db.prepare('SELECT workspaceId FROM chats WHERE id = ?').get(chatId) as
    { workspaceId: string } | undefined
  return row?.workspaceId
}

/** A workspace's project path, for resolving a relative file path the agent passes. */
export function getWorkspacePath(id: string): string | undefined {
  const row = db.prepare('SELECT path FROM workspaces WHERE id = ?').get(id) as
    { path: string } | undefined
  return row?.path
}

export function getRecentHistory(limit = 6): { url: string; title: string }[] {
  return db
    .prepare('SELECT url, title FROM history ORDER BY visitCount DESC, lastVisit DESC LIMIT ?')
    .all(limit) as { url: string; title: string }[]
}

export function getWorkspaceName(id: string): string | undefined {
  const row = db.prepare('SELECT name FROM workspaces WHERE id = ?').get(id) as
    { name: string } | undefined
  return row?.name
}

/**
 * The conversation a hook event came from, matched on Claude's own session id.
 * Chats name themselves after what they turned out to be about, so this is the
 * one line that says what a notification is *for* — "Finished" on its own tells
 * you nothing when four projects are running.
 */
export function getChatTitleBySession(sessionId: string): string | undefined {
  const row = db.prepare('SELECT title FROM chats WHERE claudeSessionId = ?').get(sessionId) as
    { title: string | null } | undefined
  return row?.title ?? undefined
}

/** Append to the activity log the dashboard reads. Cheap, fire-and-forget. */
export function recordEvent(kind: string, workspaceId?: string | null, n = 0): void {
  try {
    db.prepare('INSERT INTO events (ts, workspaceId, kind, n) VALUES (?, ?, ?, ?)').run(
      Date.now(),
      workspaceId ?? null,
      kind,
      Math.max(0, Math.floor(n) || 0)
    )
  } catch {
    // never let bookkeeping break the app
  }
}

/**
 * Everything the dashboard shows. The events table only started filling in
 * v1.1, but chat transcripts carry per-message timestamps going back much
 * further — so turns are reconstructed from both sources. Where a day has
 * entries from both (recent sessions log each turn twice: once as an event,
 * once as a saved assistant message), the richer source wins for that day
 * rather than double-counting.
 */
export function getDashboard(rangeDays = 14): unknown {
  const range = Math.min(365, Math.max(7, Math.floor(rangeDays) || 14))
  const dayMs = 86_400_000
  const now = Date.now()
  const tzOffMs = new Date().getTimezoneOffset() * 60_000
  // The local calendar day a moment fell on, with the offset of THAT moment (a day before the clocks
  // changed was an hour off with today's offset).
  const dayOf = (ts: number): number =>
    Math.floor((ts - new Date(ts).getTimezoneOffset() * 60_000) / dayMs)

  type Entry = { ts: number; ws: string | null }
  const evEntries: Entry[] = (
    db.prepare("SELECT ts, workspaceId ws FROM events WHERE kind='turn'").all() as {
      ts: number
      ws: string | null
    }[]
  ).map((r) => ({ ts: r.ts, ws: r.ws }))

  // Backfill from transcripts: every saved assistant message is one turn.
  const msgEntries: Entry[] = []
  let totalMessages = 0
  const chatRows = db
    .prepare('SELECT d.id, c.workspaceId, d.data FROM chat_data d JOIN chats c ON c.id = d.id')
    .all() as {
    id: string
    workspaceId: string
    data: string
  }[]
  /** Chats whose messages are in their saved transcript. */
  const inTranscript = new Set<string>()
  for (const row of chatRows) {
    try {
      const items = JSON.parse(row.data) as {
        kind?: string
        msg?: { role?: string; at?: number; system?: boolean }
      }[]
      if (!Array.isArray(items)) continue
      for (const it of items) {
        if (it?.kind !== 'msg' || !it.msg || it.msg.system) continue
        totalMessages += 1
        inTranscript.add(row.id)
        if (it.msg.role === 'assistant' && typeof it.msg.at === 'number')
          msgEntries.push({ ts: it.msg.at, ws: row.workspaceId })
      }
    } catch {
      // one corrupt transcript shouldn't blank the dashboard
    }
  }
  // Most chats have no saved transcript at all (on a real Mac: 50 of 178) —
  // their conversation is only in chat_events, which the statistics never
  // read, so they showed a fraction of the messages. A user or assistant event
  // is a message, a turn_end is a turn. Only for chats the transcript did not
  // already count, so nothing is counted twice.
  const evRows = db
    .prepare(
      `SELECT e.chatId id, c.workspaceId ws, e.ts ts, e.kind kind
         FROM chat_events e JOIN chats c ON c.id = e.chatId
        WHERE e.kind IN ('user', 'assistant', 'turn_end')`
    )
    .all() as { id: string; ws: string; ts: number; kind: string }[]
  /** Each chat's last turn end — when an agent finished (shared/finished-work.ts). */
  const lastTurnEnd = new Map<string, number>()
  for (const r of evRows) {
    if (r.kind === 'turn_end' && r.ts > (lastTurnEnd.get(r.id) ?? 0)) lastTurnEnd.set(r.id, r.ts)
    if (inTranscript.has(r.id)) continue
    if (r.kind === 'turn_end') msgEntries.push({ ts: r.ts, ws: r.ws })
    else totalMessages += 1
  }

  // Per-day, keep whichever source saw more turns that day.
  const byDay = (list: Entry[]): Map<number, Entry[]> => {
    const m = new Map<number, Entry[]>()
    for (const e of list) {
      const d = dayOf(e.ts)
      const arr = m.get(d)
      if (arr) arr.push(e)
      else m.set(d, [e])
    }
    return m
  }
  const evByDay = byDay(evEntries)
  const msgByDay = byDay(msgEntries)
  const turns: Entry[] = []
  for (const d of new Set([...evByDay.keys(), ...msgByDay.keys()])) {
    const ev = evByDay.get(d) ?? []
    const msg = msgByDay.get(d) ?? []
    turns.push(...(msg.length >= ev.length ? msg : ev))
  }

  const today = dayOf(now)
  const turnDay = new Map<Entry, number>()
  for (const e of turns) turnDay.set(e, dayOf(e.ts))
  const dOf = (e: Entry): number => turnDay.get(e) as number
  const inDays = (e: Entry, from: number, to = today): boolean => dOf(e) >= from && dOf(e) <= to
  const turnsToday = turns.filter((e) => dOf(e) === today).length
  // Finished work: agents that reached Done or closed after finishing, plus board cards moved to
  // Done that no counted agent covers (shared/finished-work.ts). It used to be `task-done` events
  // only (board cards), which read 2 on a day 30 agents shipped.
  const agentRows = db
    .prepare(
      `SELECT id, conductorState state, conductorStateBy stateBy, conductorStateAt stateAt,
              conductorClosedAt closedAt, conductorReviewOf reviewOf, workspaceId ws
         FROM chats WHERE conductorParentId IS NOT NULL`
    )
    .all() as {
    id: string
    state: string | null
    stateBy: string | null
    stateAt: number | null
    closedAt: number | null
    reviewOf: string | null
    ws: string | null
  }[]
  const doneCards = db
    .prepare("SELECT chatId, updatedAt, workspaceId ws FROM cards WHERE status = 'done'")
    .all() as { chatId: string | null; updatedAt: number; ws: string | null }[]
  const allFinishes = finishes(
    agentRows.map((r) => ({
      id: r.id,
      state: r.state,
      stateAt: r.stateBy === 'agent' ? null : r.stateAt,
      closedAt: r.closedAt,
      lastTurnAt: lastTurnEnd.get(r.id) ?? null,
      reviewer: !!r.reviewOf,
      ws: r.ws
    })),
    doneCards.map((c) => ({ chatId: c.chatId, doneAt: c.updatedAt, ws: c.ws })),
    dayOf
  )
  const done = tallyFinishes(allFinishes, today, dayOf)
  const dayLabel = (d: number): string =>
    new Date((d + 1) * dayMs + tzOffMs - 1).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric'
    })
  const tasksToday = done.today.total
  const tasksTotal = done.all.total
  const finished = {
    today: done.today,
    week: done.week,
    best: done.best ? { date: dayLabel(done.best.day), total: done.best.total } : null
  }

  // Streaks over the merged turn days: current (ending today/yesterday) + longest ever.
  const days = new Set(turns.map((e) => dOf(e)))
  let streak = 0
  let cursor = today
  if (!days.has(cursor)) cursor -= 1
  while (days.has(cursor)) {
    streak += 1
    cursor -= 1
  }
  let longestStreak = 0
  const sortedDays = [...days].sort((a, b) => a - b)
  let run = 0
  for (let i = 0; i < sortedDays.length; i++) {
    run = i > 0 && sortedDays[i] === sortedDays[i - 1] + 1 ? run + 1 : 1
    if (run > longestStreak) longestStreak = run
  }

  // Token chart over the selected range — kind='tokens' events carry the
  // per-turn context+output total in n. Short ranges label weekdays; longer
  // ones label the first bar of each week with the date.
  const tokRows = withTurnEndTokens(
    (
      db.prepare("SELECT ts, workspaceId ws, n FROM events WHERE kind='tokens'").all() as TokenRow[]
    ).filter((r) => r.n > 0),
    (
      db
        .prepare(
          `SELECT e.ts ts, c.workspaceId ws, json_extract(e.data, '$.tokens') n
             FROM chat_events e JOIN chats c ON c.id = e.chatId WHERE e.kind = 'turn_end'`
        )
        .all() as { ts: number; ws: string | null; n: number | null }[]
    ).map((r) => ({ ts: r.ts, ws: r.ws, n: Number(r.n) || 0 }))
  ).map((r) => ({ ...r, d: dayOf(r.ts) }))
  const tokDays = new Map<number, number>()
  for (const r of tokRows) tokDays.set(r.d, (tokDays.get(r.d) ?? 0) + r.n)
  const tokIn = (from: number, to = today): number => {
    let t = 0
    for (const [d, n] of tokDays) if (d >= from && d <= to) t += n
    return t
  }
  const turnsPerDay = new Map<number, number>()
  for (const e of turns) turnsPerDay.set(dOf(e), (turnsPerDay.get(dOf(e)) ?? 0) + 1)
  const spark: { day: string; date: string; turns: number; tokens: number }[] = []
  for (let i = range - 1; i >= 0; i--) {
    const d = today - i
    const date = new Date((d + 1) * dayMs + tzOffMs - 1)
    const label =
      range <= 14
        ? date.toLocaleDateString(undefined, { weekday: 'narrow' })
        : date.getDay() === 1
          ? date.toLocaleDateString(undefined, { day: 'numeric', month: 'numeric' })
          : ''
    spark.push({
      day: label,
      // The label is a single letter at 14 days and blank at 90 — the tooltip
      // needs the actual day, not "S".
      date: date.toLocaleDateString(undefined, {
        weekday: 'short',
        day: 'numeric',
        month: 'short'
      }),
      turns: turnsPerDay.get(d) ?? 0,
      tokens: tokDays.get(d) ?? 0
    })
  }

  // Attention per project — 7 days and all-time.
  const wsNames = new Map(
    (db.prepare('SELECT id, name FROM workspaces').all() as { id: string; name: string }[]).map(
      (w) => [w.id, w.name]
    )
  )
  const finishedByProject = finishesByProject(allFinishes, today, 7, dayOf)
    .map((f) => ({ id: f.ws, name: wsNames.get(f.ws) ?? '', n: f.total }))
    .filter((f) => f.name)
    .slice(0, 8)
  // The Conductor cards: asks that needed the person, agent time, per finished agent, the week in a line.
  const dNow = new Date()
  const winFrom = new Date(dNow.getFullYear(), dNow.getMonth(), dNow.getDate() - 6).getTime()
  const statRows = db
    .prepare(
      `SELECT e.chatId id, c.workspaceId ws, e.ts ts,
              CASE e.kind
                WHEN 'assistant' THEN 'ask'
                WHEN 'user' THEN CASE WHEN json_extract(e.data, '$.text') LIKE '[Superagent]%'
                                        OR json_extract(e.data, '$.text') LIKE '[Conductor]%'
                                      THEN 'notice' ELSE 'person' END
                ELSE e.kind END k,
              CASE WHEN e.kind IN ('approval', 'approval_end') THEN json_extract(e.data, '$.id') END ref,
              CASE WHEN e.kind = 'approval_end' THEN json_extract(e.data, '$.outcome') END outcome,
              CASE WHEN e.kind = 'turn_end' THEN json_extract(e.data, '$.tokens') END tokens
         FROM chat_events e JOIN chats c ON c.id = e.chatId
        WHERE e.ts >= ?
          AND (e.kind IN ('user', 'turn_end', 'approval', 'approval_end')
               OR (e.kind = 'assistant' AND instr(e.data, '\`\`\`ask') > 0))
        ORDER BY e.chatId, e.seq`
    )
    .all(winFrom - 14 * dayMs) as StatRow[]
  const mainIds = new Set(
    (
      db
        .prepare('SELECT conductorChatId id FROM workspaces WHERE conductorChatId IS NOT NULL')
        .all() as { id: string }[]
    ).map((r) => r.id)
  )
  const weekAgentFinishes = allFinishes.filter(
    (f) => f.kind === 'agent' && dayOf(f.at) > today - 7 && dayOf(f.at) <= today
  )
  const extra = extraStats(statRows, winFrom, mainIds, weekAgentFinishes)
  const named = <T extends { ws: string }>(
    l: T[]
  ): (Omit<T, 'ws'> & { id: string; name: string })[] =>
    l
      .filter((x) => wsNames.has(x.ws))
      .map(({ ws, ...rest }) => ({ ...rest, id: ws, name: wsNames.get(ws) as string }))
  const finishedPerDay: { day: string; n: number }[] = []
  for (let i = 6; i >= 0; i--) {
    const d = today - i
    finishedPerDay.push({
      day: new Date((d + 1) * dayMs + tzOffMs - 1).toLocaleDateString(undefined, {
        weekday: 'narrow'
      }),
      n: allFinishes.filter((f) => dayOf(f.at) === d).length
    })
  }
  const prevWeekFinished = allFinishes.filter(
    (f) => dayOf(f.at) >= today - 13 && dayOf(f.at) <= today - 7
  ).length
  const turnsByDay = new Map<number, number>()
  for (const e of turns)
    if (inDays(e, today - 6)) turnsByDay.set(dOf(e), (turnsByDay.get(dOf(e)) ?? 0) + 1)
  let busiestWeekDay: string | null = null
  let busiestN = 0
  for (const [d, n] of turnsByDay)
    if (n > busiestN) {
      busiestN = n
      busiestWeekDay = new Date(d * dayMs + dayMs / 2).toLocaleDateString(undefined, {
        weekday: 'long',
        timeZone: 'UTC'
      })
    }
  const conductor = {
    needed: { ...extra.needed, byProject: named(extra.needed.byProject).slice(0, 5) },
    agentTime: { ...extra.agentTime, byProject: named(extra.agentTime.byProject).slice(0, 5) },
    perFinished: extra.perFinished,
    finishedPerDay,
    summary: weeklySummary({
      finishedWeek: done.week.total,
      finishedPrevWeek: prevWeekFinished,
      topProject: finishedByProject[0]
        ? { name: finishedByProject[0].name, n: finishedByProject[0].n }
        : null,
      asks: extra.needed.count,
      within15: extra.needed.within15,
      answered: extra.needed.answered,
      busiestDay: busiestWeekDay
    })
  }
  const tally = (list: Entry[]): { id: string; name: string; turns: number }[] => {
    const m = new Map<string, number>()
    for (const e of list) if (e.ws && wsNames.get(e.ws)) m.set(e.ws, (m.get(e.ws) ?? 0) + 1)
    return [...m.entries()]
      .map(([id, n]) => ({ id, name: wsNames.get(id) as string, turns: n }))
      .sort((a, b) => b.turns - a.turns)
  }
  const attention = tally(turns.filter((e) => inDays(e, today - 6))).slice(0, 8)
  const attentionAll = tally(turns).slice(0, 5)

  // Busiest hours (turns by hour-of-day, last 30 days).
  const hours = new Array<number>(24).fill(0)
  for (const e of turns) {
    if (inDays(e, today - 29)) hours[new Date(e.ts).getHours()] += 1
  }

  // Busiest single day ever.
  let busiestDay: { date: string; turns: number } | null = null
  for (const d of days) {
    const n = turnsPerDay.get(d) ?? 0
    if (!busiestDay || n > busiestDay.turns)
      busiestDay = {
        date: new Date((d + 1) * dayMs + tzOffMs - 1).toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric'
        }),
        turns: n
      }
  }

  const tokensTotal = tokIn(-Infinity, Infinity)
  const tokens = {
    today: tokIn(today, today),
    week: tokIn(today - 6),
    month: tokIn(today - 29)
  }

  // The new part of those tokens (turn ends since 2026-12-21 record it beside the total).
  const tokensFresh = freshTokens(
    (
      db
        .prepare(
          `SELECT ts, json_extract(data, '$.tokens') n, json_extract(data, '$.tokensNew') fresh
             FROM chat_events WHERE kind = 'turn_end' AND json_extract(data, '$.tokensNew') IS NOT NULL`
        )
        .all() as { ts: number; n: number | null; fresh: number | null }[]
    ).map((r) => ({ ts: r.ts, d: dayOf(r.ts), n: Number(r.n) || 0, fresh: Number(r.fresh) || 0 })),
    today
  )

  // Week-over-week momentum: this 7 days vs the 7 before.
  // Whole calendar days like "Finished · N in 7 days": today and the six before, against the seven before.
  const turnsWeek = turns.filter((e) => inDays(e, today - 6)).length
  const turnsPrevWeek = turns.filter((e) => inDays(e, today - 13, today - 7)).length
  const trends = {
    turnsWeek,
    turnsPrevWeek,
    tokensWeek: tokens.week,
    tokensPrevWeek: tokIn(today - 13, today - 7)
  }

  // Weekly rhythm: average turns per weekday over the last 8 weeks (Mon-first).
  const weekday = new Array<number>(7).fill(0)
  for (const e of turns) {
    if (inDays(e, today - 55)) weekday[(new Date(e.ts).getDay() + 6) % 7] += 1
  }
  const weekdayAvg = weekday.map((n) => Math.round((n / 8) * 10) / 10)

  // Where the tokens went: per project, last 30 days.
  const tokByWs = new Map<string, number>()
  for (const r of tokRows)
    if (r.ws && r.d >= today - 29 && wsNames.has(r.ws))
      tokByWs.set(r.ws, (tokByWs.get(r.ws) ?? 0) + r.n)
  const tokensByProject = [...tokByWs.entries()]
    .map(([id, tokens]) => ({ id, name: wsNames.get(id) as string, tokens }))
    .filter((r) => r.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 6)
  const chatCount = (db.prepare('SELECT COUNT(*) n FROM chats').get() as { n: number }).n
  const projectCount = (db.prepare('SELECT COUNT(*) n FROM workspaces').get() as { n: number }).n

  // Average turns per active day over the last 30.
  const recentDays = sortedDays.filter((d) => d > today - 30)
  const recentTurns = turns.filter((e) => inDays(e, today - 29)).length
  const avgTurns30 = recentDays.length ? Math.round((recentTurns / recentDays.length) * 10) / 10 : 0

  // reduce, not Math.min(...spread) — a years-deep transcript history can
  // exceed the engine's argument limit and throw.
  const firstTs = turns.length ? turns.reduce((m, e) => (e.ts < m ? e.ts : m), Infinity) : null

  return {
    turnsToday,
    tasksToday,
    finished,
    finishedByProject,
    conductor,
    streak,
    longestStreak,
    spark,
    attention,
    attentionAll,
    hours,
    busiestDay,
    avgTurns30,
    activeDays30: recentDays.length,
    firstTs,
    tokens,
    tokensFresh,
    trends,
    weekdayAvg,
    tokensByProject,
    avgMsgsPerChat: chatCount ? Math.round(totalMessages / chatCount) : 0,
    totals: {
      turns: turns.length,
      tasks: tasksTotal,
      chats: chatCount,
      projects: projectCount,
      messages: totalMessages,
      tokens: tokensTotal
    }
  }
}

export type CardStatus = 'todo' | 'doing' | 'testing' | 'done'

export interface Card {
  id: string
  workspaceId: string
  title: string
  body: string
  status: CardStatus
  chatId: string | null
  branch: string | null
  /** Absolute paths of pictures attached to the item, oldest first. */
  images: string[]
  /** Free-form labels — "bug", "P1", "ios". Set by the agent or you. */
  tags: string[]
  position: number
  createdAt: number
  updatedAt: number
  /** Name of the repo this card actually belongs to, set only when it's
   *  reaching a root project's board from a repo nested inside it. */
  repo?: string
}

/** Anything unrecognised lands in Todo rather than vanishing from the list. */
export function normalizeStatus(raw: unknown): CardStatus {
  const s = String(raw ?? '')
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, '_')
  const alias: Record<string, CardStatus> = {
    todo: 'todo',
    to_do: 'todo',
    next: 'todo',
    // Cards written before the columns changed.
    backlog: 'todo',
    doing: 'doing',
    in_progress: 'doing',
    inprogress: 'doing',
    wip: 'doing',
    testing: 'testing',
    test: 'testing',
    qa: 'testing',
    review: 'testing',
    in_review: 'testing',
    done: 'done',
    complete: 'done',
    completed: 'done'
  }
  return alias[s] ?? 'todo'
}

/**
 * Where a card dropped between two others should sit. Positions are floats and
 * gaps are halved, so moving one card rewrites one row instead of renumbering
 * the column — which matters when the agent is reordering while you're looking
 * at it.
 */
export function positionBetween(before: number | null, after: number | null): number {
  if (before === null && after === null) return 1000
  if (before === null) return after! - 1000
  if (after === null) return before + 1000
  return (before + after) / 2
}

/**
 * Where a card lands when dropped "before" another. `column` is the target
 * column's positions in order, already excluding the card being moved; `before`
 * is the position of the card it was dropped onto, or undefined to append.
 *
 * Pulled out because the off-by-one here is invisible: a wrong answer doesn't
 * throw, it just quietly puts the card one slot away from where you dropped it.
 */
export function insertIndex(column: number[], before: number | undefined): number {
  if (before === undefined) return column.length
  const at = column.findIndex((p) => p >= before)
  return at === -1 ? column.length : at
}

/**
 * Whether `childPath` sits inside `rootPath` — opening `~/proj/sub` after
 * `~/proj` is the case a root project's board aggregates.
 *
 * A plain `startsWith` would also match `~/proj-2` against root `~/proj`, so
 * the comparison is anchored on a full path segment.
 */
export function isNestedPath(childPath: string, rootPath: string): boolean {
  if (!childPath || !rootPath || childPath === rootPath) return false
  const prefix = rootPath.endsWith(sep) ? rootPath : rootPath + sep
  return childPath.startsWith(prefix)
}

/** SQLite has no arrays, so images/tags ride as JSON text and are parsed here. */
function hydrate(row: unknown): Card {
  const r = row as Card & { images: string | string[]; tags?: string | string[] }
  const parseArr = (v: string | string[] | undefined): string[] => {
    try {
      return typeof v === 'string' ? (JSON.parse(v) as string[]) : (v ?? [])
    } catch {
      return []
    }
  }
  return { ...r, images: parseArr(r.images), tags: parseArr(r.tags) }
}

function cardsForWorkspace(workspaceId: string): Card[] {
  return (
    db
      .prepare('SELECT * FROM cards WHERE workspaceId = ? ORDER BY position ASC, createdAt ASC')
      .all(workspaceId) as unknown[]
  ).map(hydrate)
}

/** One card by id, or undefined. */
export function getCard(id: string): Card | undefined {
  const row = db.prepare('SELECT * FROM cards WHERE id = ?').get(id)
  return row ? hydrate(row) : undefined
}

/** Every open card (not done) in every project, oldest first within each: Today's to-do list. */
export function openCards(): Card[] {
  return (
    db
      .prepare(
        "SELECT * FROM cards WHERE status != 'done' ORDER BY workspaceId, position ASC, createdAt ASC"
      )
      .all() as unknown[]
  ).map(hydrate)
}

/** Workspaces whose folder lives inside `rootPath` — the repos a root project contains. */
function nestedWorkspaces(rootPath: string): Workspace[] {
  return (db.prepare('SELECT * FROM workspaces').all() as Workspace[]).filter((w) =>
    isNestedPath(w.path, rootPath)
  )
}

/**
 * A project's board plus, for a root that contains other opened repos, every
 * card filed against those repos too — read-through, not a migration. Each
 * repo keeps owning and showing its own cards; the root just also shows them,
 * tagged with which repo they came from, so nothing an agent filed while
 * working in a subrepo goes missing from the root's view.
 */
export function listCards(workspaceId: string): Card[] {
  const own = cardsForWorkspace(workspaceId)
  const root = getWorkspace(workspaceId)
  if (!root?.path) return own
  const nested = nestedWorkspaces(root.path)
  if (nested.length === 0) return own
  const fromNested = nested.flatMap((w) =>
    cardsForWorkspace(w.id).map((c) => ({ ...c, repo: w.name }))
  )
  return [...own, ...fromNested].sort(
    (a, b) => a.position - b.position || a.createdAt - b.createdAt
  )
}

/** Trim, drop blanks, cap length and count, de-dupe — a tag list stays sane. */
export function cleanTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const t of tags) {
    const s = String(t).trim().slice(0, 32)
    if (!s || seen.has(s.toLowerCase())) continue
    seen.add(s.toLowerCase())
    out.push(s)
    if (out.length >= 12) break
  }
  return out
}

export function addCard(
  workspaceId: string,
  title: string,
  opts: {
    body?: string
    status?: unknown
    chatId?: string | null
    branch?: string | null
    tags?: string[]
  } = {}
): Card {
  const status = normalizeStatus(opts.status ?? 'todo')
  const last = db
    .prepare('SELECT MAX(position) p FROM cards WHERE workspaceId = ? AND status = ?')
    .get(workspaceId, status) as { p: number | null }
  const now = Date.now()
  const card: Card = {
    id: randomUUID(),
    workspaceId,
    // Both callers refuse a blank title, but a card with none is invisible on
    // the board with no way to say what it was — so the invariant lives here
    // too, where it can't be bypassed.
    title: title.trim().slice(0, 200) || 'Untitled',
    body: (opts.body ?? '').slice(0, 4000),
    status,
    chatId: opts.chatId ?? null,
    branch: opts.branch ?? null,
    images: [],
    tags: cleanTags(opts.tags),
    position: positionBetween(last.p ?? null, null),
    createdAt: now,
    updatedAt: now
  }
  db.prepare(
    `INSERT INTO cards (id, workspaceId, title, body, status, chatId, branch, images, tags, position, createdAt, updatedAt)
     VALUES (@id, @workspaceId, @title, @body, @status, @chatId, @branch, @images, @tags, @position, @createdAt, @updatedAt)`
  ).run({ ...card, images: JSON.stringify(card.images), tags: JSON.stringify(card.tags) })
  return card
}

export function updateCard(
  id: string,
  patch: {
    title?: string
    body?: string
    status?: unknown
    chatId?: string | null
    branch?: string | null
    images?: string[]
    tags?: string[]
  }
): Card | undefined {
  const row = db.prepare('SELECT * FROM cards WHERE id = ?').get(id)
  if (!row) return undefined
  const existing = hydrate(row)
  const status = patch.status === undefined ? existing.status : normalizeStatus(patch.status)
  // Moving to another column puts the card at the end of it; staying put keeps
  // its place, so an edit doesn't reshuffle the board under you.
  let position = existing.position
  if (status !== existing.status) {
    const last = db
      .prepare('SELECT MAX(position) p FROM cards WHERE workspaceId = ? AND status = ?')
      .get(existing.workspaceId, status) as { p: number | null }
    position = positionBetween(last.p ?? null, null)
  }
  const next: Card = {
    ...existing,
    title: patch.title === undefined ? existing.title : patch.title.trim().slice(0, 200),
    body: patch.body === undefined ? existing.body : patch.body.slice(0, 4000),
    status,
    chatId: patch.chatId === undefined ? existing.chatId : patch.chatId,
    branch: patch.branch === undefined ? existing.branch : patch.branch,
    images: patch.images === undefined ? existing.images : patch.images,
    tags: patch.tags === undefined ? existing.tags : cleanTags(patch.tags),
    position,
    updatedAt: Date.now()
  }
  db.prepare(
    `UPDATE cards SET title=@title, body=@body, status=@status, chatId=@chatId,
     branch=@branch, images=@images, tags=@tags, position=@position, updatedAt=@updatedAt WHERE id=@id`
  ).run({ ...next, images: JSON.stringify(next.images), tags: JSON.stringify(next.tags) })
  if (status === 'done' && existing.status !== 'done') {
    recordEvent('task-done', existing.workspaceId)
  }
  return next
}

/** Reorder within a column, or move to a specific slot in another one. */
export function moveCard(id: string, status: unknown, beforeId: string | null): Card | undefined {
  const row0 = db.prepare('SELECT * FROM cards WHERE id = ?').get(id)
  if (!row0) return undefined
  const existing = hydrate(row0)
  const target = normalizeStatus(status)
  const column = (
    db
      .prepare(
        'SELECT * FROM cards WHERE workspaceId = ? AND status = ? AND id != ? ORDER BY position ASC'
      )
      .all(existing.workspaceId, target, id) as { position: number }[]
  ).map((c) => c.position)
  const idx = beforeId
    ? (
        db.prepare('SELECT position FROM cards WHERE id = ?').get(beforeId) as
          { position: number } | undefined
      )?.position
    : undefined
  const i = insertIndex(column, idx)
  const position = positionBetween(
    i > 0 ? column[i - 1] : null,
    i < column.length ? column[i] : null
  )
  db.prepare('UPDATE cards SET status=?, position=?, updatedAt=? WHERE id=?').run(
    target,
    position,
    Date.now(),
    id
  )
  if (target === 'done' && existing.status !== 'done')
    recordEvent('task-done', existing.workspaceId)
  return hydrate(db.prepare('SELECT * FROM cards WHERE id = ?').get(id))
}

/**
 * Save a picture attached to a list item. Files live on disk beside the
 * database — a screenshot inlined into SQLite would bloat every read of the
 * list for the sake of something shown in one detail view.
 */
export function saveCardImage(cardId: string, name: string, bytes: Uint8Array): string | null {
  const row = db.prepare('SELECT id FROM cards WHERE id = ?').get(cardId)
  if (!row) return null
  const dir = join(app.getPath('userData'), 'card-images', cardId)
  mkdirSync(dir, { recursive: true })
  const safe = (name || 'image.png').replace(/[^\w.-]/g, '_').slice(-64)
  const file = join(dir, `${Date.now()}-${safe}`)
  writeFileSync(file, bytes)
  const card = hydrate(db.prepare('SELECT * FROM cards WHERE id = ?').get(cardId))
  updateCard(cardId, { images: [...card.images, file] })
  return file
}

export function removeCardImage(cardId: string, path: string): void {
  const row = db.prepare('SELECT * FROM cards WHERE id = ?').get(cardId)
  if (!row) return
  const card = hydrate(row)
  updateCard(cardId, { images: card.images.filter((p) => p !== path) })
  try {
    unlinkSync(path)
  } catch {
    /* already gone, or never written */
  }
}

export function removeCard(id: string): void {
  db.prepare('DELETE FROM cards WHERE id = ?').run(id)
}

export interface CalendarEvent {
  id: string
  title: string
  start: string
  end: string | null
  allDay: boolean
  notes: string
  color: string | null
  createdAt: number
  updatedAt: number
}

function hydrateEvent(row: unknown): CalendarEvent {
  const r = row as Omit<CalendarEvent, 'allDay'> & { allDay: number }
  return { ...r, allDay: !!r.allDay }
}

/** Events whose day overlaps [from, to) (ISO date strings), for a month view. */
export function listCalendarEvents(from?: string, to?: string): CalendarEvent[] {
  // Compare on the date portion so a timed event still matches its day.
  const rows =
    from && to
      ? db
          .prepare(
            'SELECT * FROM calendar_events WHERE substr(start,1,10) < ? AND substr(COALESCE(end,start),1,10) >= ? ORDER BY start ASC'
          )
          .all(to, from)
      : db.prepare('SELECT * FROM calendar_events ORDER BY start ASC').all()
  return (rows as unknown[]).map(hydrateEvent)
}

export function addCalendarEvent(e: {
  title: string
  start: string
  end?: string | null
  allDay?: boolean
  notes?: string
  color?: string | null
}): CalendarEvent {
  const now = Date.now()
  const ev: CalendarEvent = {
    id: randomUUID(),
    title: e.title.trim().slice(0, 200) || 'Untitled event',
    start: e.start,
    end: e.end ?? null,
    allDay: !!e.allDay,
    notes: (e.notes ?? '').slice(0, 4000),
    color: e.color ?? null,
    createdAt: now,
    updatedAt: now
  }
  db.prepare(
    `INSERT INTO calendar_events (id, title, start, end, allDay, notes, color, createdAt, updatedAt)
     VALUES (@id, @title, @start, @end, @allDay, @notes, @color, @createdAt, @updatedAt)`
  ).run({ ...ev, allDay: ev.allDay ? 1 : 0 })
  return ev
}

export function updateCalendarEvent(
  id: string,
  patch: Partial<Omit<CalendarEvent, 'id' | 'createdAt' | 'updatedAt'>>
): CalendarEvent | undefined {
  const row = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id)
  if (!row) return undefined
  const cur = hydrateEvent(row)
  const next: CalendarEvent = {
    ...cur,
    ...patch,
    title: patch.title === undefined ? cur.title : patch.title.trim().slice(0, 200) || cur.title,
    notes: patch.notes === undefined ? cur.notes : patch.notes.slice(0, 4000),
    updatedAt: Date.now()
  }
  db.prepare(
    `UPDATE calendar_events SET title=@title, start=@start, end=@end, allDay=@allDay,
     notes=@notes, color=@color, updatedAt=@updatedAt WHERE id=@id`
  ).run({ ...next, allDay: next.allDay ? 1 : 0 })
  return next
}

export function removeCalendarEvent(id: string): void {
  db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id)
}

export async function registerStoreIpc(): Promise<void> {
  // Another program holding the files for a moment (sqlite3 .backup, a copy, a long read) is not
  // a reason to stop: tried again for ~8 s before index.ts says anything.
  await retryAsync(
    async () => {
      initStore()
      await transcriptRequest('barrier')
    },
    {
      budgetMs: 8000,
      onRetry: (err, n) =>
        healthLog(`store open try ${n} failed (${(err as Error)?.message ?? err}); trying again`)
    }
  )

  // Ensuring the ungrouped section here means the sidebar always has somewhere
  // to draw a project with no group — including installs made before there
  // was such a thing.
  ipcMain.handle('store:tree', () => {
    flatGroupId()
    return getTree()
  })

  // Spaces (shown to the person as "workspaces"): list, make, rename, delete, switch, file a project.
  ipcMain.handle('spaces:list', () => spacesState())
  // The projects of the OTHER Spaces. The window keeps the ones it has open mounted (hidden) through
  // a switch: unmounting a chat view stops its agent, so a switch used to stop every agent of the
  // workspace left behind and rebuild its views on the way back.
  ipcMain.handle('store:parked', () => {
    const shown = new Set(getTree().flatMap((g) => g.workspaces.map((w) => w.id)))
    return {
      space: activeSpaceId(),
      workspaces: getFullTree()
        .flatMap((g) => g.workspaces)
        .filter((w) => !shown.has(w.id))
    }
  })
  ipcMain.handle('spaces:create', (_e, name: string, andSwitch?: boolean) => {
    const id = createSpace(String(name ?? ''))
    if (andSwitch) setActiveSpace(id)
    return { ...spacesChanged(), id }
  })
  ipcMain.handle('spaces:rename', (_e, id: string, name: string) => {
    renameSpace(String(id), String(name ?? ''))
    return spacesChanged()
  })
  ipcMain.handle('spaces:delete', (_e, id: string) => {
    deleteSpace(String(id))
    return spacesChanged()
  })
  ipcMain.handle('spaces:switch', (_e, id: string) => {
    setActiveSpace(String(id))
    return spacesChanged()
  })
  // Show the workspace a project lives in (⌘K to a Conductor or chat of another one).
  // True when it had to switch; the tree and chats are then the new workspace's.
  ipcMain.handle('spaces:reveal', (_e, workspaceId: string) => {
    const switched = revealSpaceOf(String(workspaceId))
    if (switched) spacesChanged()
    return switched
  })
  ipcMain.handle('spaces:assign', (_e, workspaceId: string, spaceId: string) => {
    assignSpace(String(workspaceId), String(spaceId))
    return spacesChanged()
  })

  // Every writer announces itself, so a board open in any window redraws no
  // matter who moved the card — the agent, this window, or another one. A
  // root project's board aggregates its repos' cards, so a change inside a
  // repo has to redraw the root's view too, not just the repo's own.
  const announce = announceBoard
  const ownerOf = cardOwner

  ipcMain.handle('board:list', (_e, workspaceId: string) => listCards(workspaceId))
  ipcMain.handle(
    'board:add',
    (
      _e,
      workspaceId: string,
      title: string,
      opts?: { body?: string; status?: string; tags?: string[] }
    ) => {
      const card = addCard(workspaceId, title, opts ?? {})
      announce(workspaceId)
      return card
    }
  )
  ipcMain.handle(
    'board:update',
    (
      _e,
      id: string,
      patch: { title?: string; body?: string; status?: string; tags?: string[] }
    ) => {
      const card = updateCard(id, patch)
      announce(card?.workspaceId)
      return card
    }
  )
  ipcMain.handle('board:move', (_e, id: string, status: string, beforeId: string | null) => {
    const card = moveCard(id, status, beforeId)
    announce(card?.workspaceId)
    return card
  })
  ipcMain.handle('board:addImage', (_e, cardId: string, name: string, bytes: Uint8Array) => {
    const path = saveCardImage(cardId, name, bytes)
    announce(ownerOf(cardId))
    return path
  })
  ipcMain.handle('board:removeImage', (_e, cardId: string, path: string) => {
    const ws = ownerOf(cardId)
    removeCardImage(cardId, path)
    announce(ws)
    return true
  })
  // Pictures live outside the app, so the renderer can't just point an <img> at
  // them — hand back a data URI instead of loosening the file:// rules.
  ipcMain.handle('board:imageData', (_e, path: string) => {
    try {
      const ext = path.split('.').pop()?.toLowerCase() ?? 'png'
      const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`
      return `data:${mime};base64,${readFileSync(path).toString('base64')}`
    } catch {
      return null
    }
  })
  ipcMain.handle('calendar:list', (_e, from?: string, to?: string) => listCalendarEvents(from, to))
  ipcMain.handle('calendar:add', (_e, e) => addCalendarEvent(e))
  ipcMain.handle('calendar:update', (_e, id: string, patch) => updateCalendarEvent(id, patch))
  ipcMain.handle('calendar:remove', (_e, id: string) => removeCalendarEvent(id))
  ipcMain.handle('board:remove', (_e, id: string) => removeCardAndTell(id))

  ipcMain.handle('store:createGroup', (_e, name: string) => {
    createGroupFirst(name)
    return getTree()
  })

  ipcMain.handle(
    'store:updateGroup',
    (_e, id: string, patch: Partial<Pick<Group, 'name' | 'color' | 'collapsed'>>) => {
      updateGroup(id, patch)
      return getTree()
    }
  )

  ipcMain.handle('store:deleteGroup', (_e, id: string) => {
    deleteGroup(id)
    return getTree()
  })

  /**
   * The desktop chat's home: a workspace that is not a project.
   *
   * Its working directory is a folder of ours under userData rather than the
   * user's home — the agent has to run somewhere, and somewhere it can write
   * scratch files without leaving them in the middle of anything.
   */
  ipcMain.handle('store:flat-group', () => flatGroupId())
  ipcMain.handle('desktop:chat-home', () => ensureDesktopWorkspace())
  registerStoreIpcTail()
}

/**
 * The desktop chat's home: a workspace that is not a project.
 *
 * Its working directory is a folder of ours under userData rather than the
 * user's home — the agent has to run somewhere, and somewhere it can write
 * scratch files without leaving them in the middle of anything. Created the
 * first time anything (the window's Computer row, or a phone's) asks for it.
 */
/** Per project: when a conversation in it was last touched, and whether one is pinned. */
export function lastUsedByWorkspace(): Record<string, { usedAt: number; pinned: boolean }> {
  const rows = db
    .prepare(
      'SELECT workspaceId, MAX(updatedAt) AS usedAt, MAX(pinned) AS pinned FROM chats GROUP BY workspaceId'
    )
    .all() as { workspaceId: string; usedAt: number | null; pinned: number | null }[]
  const out: Record<string, { usedAt: number; pinned: boolean }> = {}
  for (const r of rows) out[r.workspaceId] = { usedAt: r.usedAt ?? 0, pinned: !!r.pinned }
  return out
}

export function ensureDesktopWorkspace(): { workspaceId: string; cwd: string } {
  {
    const cwd = join(app.getPath('userData'), 'desktop-chat')
    mkdirSync(cwd, { recursive: true })
    // The chat reads the desktop through ./files. The desk is a real folder
    // now, so this is one symlink to it rather than a mirror of per-file links
    // rebuilt on every change — the agent sees the whole desk, folders and
    // all, always current, and browsing into a folder no longer changes what
    // it can read. Replaces the old files/ directory of individual links.
    try {
      const files = join(cwd, 'files')
      const root = deskRoot()
      const linksTo = existsSync(files) && lstatSync(files).isSymbolicLink() && realpathSync(files)
      if (linksTo !== root) {
        if (existsSync(files) || lstatSync(files, { throwIfNoEntry: false })) {
          rmSync(files, { recursive: true, force: true })
        }
        linkPath(root, files)
      }
    } catch {
      // A desk the agent cannot reach is worse degraded than fatal; the chat
      // still runs, just without ./files.
    }
    const has = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(DESKTOP_WORKSPACE_ID)
    if (!has) {
      db.prepare(
        'INSERT OR IGNORE INTO groups (id, name, color, collapsed, position) VALUES (?, ?, ?, 0, -1)'
      ).run(DESKTOP_GROUP_ID, 'Desktop', COLORS[0])
      db.prepare(
        "INSERT INTO workspaces (id, groupId, name, path, position, browserUrl, lastSessionId, kind) VALUES (?, ?, 'Chat', ?, 0, NULL, NULL, 'app')"
      ).run(DESKTOP_WORKSPACE_ID, DESKTOP_GROUP_ID, cwd)
    } else {
      // Keep the path current if userData ever moves.
      db.prepare('UPDATE workspaces SET path = ? WHERE id = ?').run(cwd, DESKTOP_WORKSPACE_ID)
    }
    return { workspaceId: DESKTOP_WORKSPACE_ID, cwd }
  }
}

function registerStoreIpcTail(): void {
  // The desk is a real folder and ./files links straight to it (see chat-home),
  // so there is nothing per-file to sync. Kept as a no-op because the renderer
  // still calls it after the one-time migration; it simply confirms the link.
  ipcMain.handle('desktop:sync-files', () => join(app.getPath('userData'), 'desktop-chat', 'files'))

  ipcMain.handle('store:createWorkspace', (_e, groupId: string, name: string, path: string) => {
    // Create it, THEN read the tree. Object properties evaluate in order, so
    // `{ tree: getTree(), workspaceId: createWorkspace(...) }` read the tree
    // before the project existed and handed the window back the list without
    // it — the project was in the database and not on screen. Doing it again
    // showed the first one (and made a second), which is why adding a folder
    // "needed two goes" and why deleting one left another behind.
    const workspaceId = createWorkspace(groupId, name, path)
    return { tree: getTree(), workspaceId }
  })

  // Browser project: no folder to pick — give Claude a private scratch cwd so
  // headless runs/routines have somewhere to work, and mark it kind='browser'.
  ipcMain.handle('store:createBrowserWorkspace', (_e, groupId: string, name: string) => {
    const workspaceId = createBrowserWorkspace(groupId, name)
    return { tree: getTree(), workspaceId }
  })

  ipcMain.handle('store:deleteWorkspace', (_e, id: string) => {
    deleteWorkspace(id)
    return getTree()
  })

  // A project holds many chats; each owns its transcript and its resumable
  // session — and the `provider` that says which agent issued it, without which
  // a Codex chat would come back as a Claude one on the next reload.
  ipcMain.handle('chat:list', (_e, workspaceId: string) =>
    db
      .prepare(
        // pending comes from kv, where BOTH clients write it — the window used
        // to read only its own localStorage copy, so a chat the phone created
        // was invisible in the sidebar until the next launch.
        `SELECT id, workspaceId, title, claudeSessionId, provider, updatedAt, pinned, pinnedAt, cwd, incognito, favorite, favoriteAt,
                ticketNumber, conductorParentId, conductorClosedAt, archivedAt,
                EXISTS(SELECT 1 FROM kv WHERE key = 'pendingBranch:' || chats.id) AS pending,
                (SELECT value FROM kv WHERE key = 'chatNow:' || chats.id) AS now
         FROM chats WHERE workspaceId = @ws AND ${VISIBLE_CHATS_WHERE} ORDER BY pinned DESC, position ASC, updatedAt ASC`
      )
      .all({ ws: workspaceId, space: activeSpaceId(), desk: DESKTOP_WORKSPACE_ID })
  )
  // Every chat in one query — the sidebar lists conversations for projects that
  // aren't open, so it can't wait for each WorkspaceView to mount.
  ipcMain.handle('chat:move', (_e, chatId: string, toIndex: number) => {
    moveChat(chatId, toIndex)
    return true
  })
  // The pictures on a message that arrived from the phone: its bytes went to
  // the agent, so the window asks for the thumbnail the Mac kept.
  ipcMain.handle('chat:image', (_e, messageId: string, index: number) =>
    readThumbnail(String(messageId), Number(index) || 0)
  )
  ipcMain.handle('chat:setNow', (_e, chatId: string, text: string) => {
    const line = String(text ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, NOW_MAX + 1)
    if ((kvGet(nowKey(String(chatId))) ?? '') === line) return false
    if (line) kvSet(nowKey(String(chatId)), line)
    else kvDel(nowKey(String(chatId)))
    return true
  })
  // The same columns, in the same order, as chat:list: the window compares the two answers to
  // keep its objects when nothing changed, and a missing column made every project row's read and
  // every full read replace each other (34 redraws of the whole sidebar at a workspace switch).
  ipcMain.handle('chat:listAll', () =>
    db
      .prepare(
        `SELECT id, workspaceId, title, claudeSessionId, provider, updatedAt, pinned, pinnedAt, cwd, incognito, favorite, favoriteAt,
                ticketNumber, conductorParentId, conductorClosedAt, archivedAt,
                EXISTS(SELECT 1 FROM kv WHERE key = 'pendingBranch:' || chats.id) AS pending,
                (SELECT value FROM kv WHERE key = 'chatNow:' || chats.id) AS now
         FROM chats
         WHERE ${VISIBLE_CHATS_WHERE}
         ORDER BY workspaceId, pinned DESC, position ASC, updatedAt ASC`
      )
      .all({ space: activeSpaceId(), desk: DESKTOP_WORKSPACE_ID })
  )
  // The other workspaces' (Spaces') projects and chats, for ⌘K to find and open.
  ipcMain.handle('chat:elsewhere', () => elsewhere(db, activeSpaceId(), DESKTOP_WORKSPACE_ID))
  // The same search the phone uses (chat.search over the companion RPC),
  // exposed to the app's own sidebar. Unlike the phone, Computer's own
  // conversations are included — there's no separate "open Computer" step in
  // the way here, so hiding them would just be a hole in the results.
  ipcMain.handle('chat:search', (_e, query: string, limit?: number) =>
    searchChats(query, 3 * (limit ?? 30))
      .filter((r) => chatInSpace(db, r.chatId, activeSpaceId(), DESKTOP_WORKSPACE_ID))
      .slice(0, limit ?? 30)
  )
  ipcMain.on('events:record', (_e, kind: string, workspaceId?: string, n?: number) =>
    recordEvent(kind, workspaceId, n)
  )

  // Durable mirror of the renderer's localStorage (UI state: paneOpen, theme,
  // onboarded…). localStorage lives in a Chromium leveldb that an unclean
  // shutdown can corrupt — which then resets it wholesale (happened 2026-08-06:
  // onboarding reappeared, pane state lost). SQLite in WAL mode survives kills;
  // the renderer restores any missing keys from here at startup.
  ipcMain.handle('kv:all', () => {
    const rows = db.prepare('SELECT key, value FROM kv').all() as {
      key: string
      value: string
    }[]
    // Main's own settings stay out of the window's copy (shared/kv-owned.ts).
    return Object.fromEntries(
      rows.filter((r) => !isMainOwnedKey(r.key)).map((r) => [r.key, r.value])
    )
  })
  ipcMain.on('kv:set', (_e, key: string, value: string) => {
    if (isMainOwnedKey(String(key))) return
    try {
      db.prepare(
        'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
      ).run(String(key), String(value))
      kvWatcher?.(String(key))
    } catch {
      // mirroring must never break the app
    }
  })
  ipcMain.on('kv:del', (_e, key: string) => {
    if (isMainOwnedKey(String(key))) return
    try {
      db.prepare('DELETE FROM kv WHERE key = ?').run(String(key))
      kvWatcher?.(String(key))
    } catch {
      /* ditto */
    }
  })
  ipcMain.handle('events:dashboard', (_e, rangeDays?: number) => getDashboard(rangeDays))

  ipcMain.handle('chat:create', (_e, workspaceId: string, cwd?: string, incognito?: boolean) => {
    if (incognito === true) return createChat(String(workspaceId), cwd, true)
    const id = randomUUID()
    const next =
      ((
        db
          .prepare('SELECT MAX(position) AS p FROM chats WHERE workspaceId = ?')
          .get(workspaceId) as { p: number | null } | undefined
      )?.p ?? -1) + 1
    db.prepare(
      'INSERT INTO chats (id, workspaceId, title, claudeSessionId, position, updatedAt, data, cwd, spaceId) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?)'
    ).run(id, workspaceId, next, Date.now(), '[]', cwd ?? null, activeSpaceId())
    return id
  })
  /**
   * Delete a conversation, and tell everything that was showing it.
   *
   * This used to be the DELETE and nothing else: no worktree removed, no phone
   * told, no other window told. So deleting a chat on the Mac left it on the
   * phone until something else happened to refresh the list, and left the
   * chat's worktree and branch on disk. The phone's own delete (chat.delete in
   * companion/rpc.ts) has done all of this for a while; the Mac's had not
   * caught up, which is the wrong way round for the device the chat was deleted
   * on.
   *
   * The imports are dynamic to keep this out of the module graph at load time —
   * companion and files both import this file.
   */
  ipcMain.handle('chat:delete', async (_e, id: string) => {
    // The worktree deliberately outlives the chat. A branch row appears for it
    // (see 'worktree:menu' in index.ts) so the work can still be landed or
    // binned — "you could see the work but had no way to land it or bin it" is
    // the bug that row was added to fix. Removing it here would discard
    // uncommitted changes with --force, from a menu item that does not warn.
    // A copy that holds only links (it never changed a repo) has no work and no branch row, so
    // nothing could ever bin it: it goes with the chat.
    const cwd = getChat(id)?.cwd ?? null
    deleteChat(id)
    if (cwd && !chatIdByCwd(cwd)) {
      const { removeShellFolder } = await import('./leftover-folder')
      if (removeShellFolder(cwd)) broadcastToWindows('projects:changed', {})
    }
    broadcastToWindows('projects:changed', {})
    const { pushChats } = await import('./companion')
    pushChats()
    // Its simulators have nobody left to use them.
    const { shutDownSimulatorsOf } = await import('./sim-cleanup')
    void shutDownSimulatorsOf(id).catch(() => undefined)
  })
  ipcMain.handle(
    'chat:update',
    (
      _e,
      id: string,
      patch: {
        title?: string | null
        claudeSessionId?: string | null
        cwd?: string | null
        provider?: AgentProvider | null
        /**
         * Write the title only while the stored one is still this (null: no
         * title yet). How an automatic name is offered: asked here, where the
         * truth is, so a name the user gave from the window, the phone or the
         * dot is never written over. False when it was not written.
         */
        onlyIfTitle?: string | null
      }
    ): boolean => {
      if ('onlyIfTitle' in patch && 'title' in patch) {
        const now = getChat(id)?.title ?? null
        if (now !== (patch.onlyIfTitle ?? null)) return false
      }
      // A rename from the window (not its automatic naming) is the person's: never renamed for them.
      if ('title' in patch && !('onlyIfTitle' in patch) && patch.title)
        kvSet(`agentTitle.by:${id}`, 'person')
      // Moving to another agent: the one left keeps its session for later, and
      // one that ran this chat before gets its own back instead of nothing.
      if ('provider' in patch && patch.provider && getChat(id)) {
        const now = getChatProvider(id)
        if (now !== patch.provider)
          patch = { ...patch, claudeSessionId: swapAgentSession(id, toProvider(patch.provider)) }
      }
      const sets: string[] = []
      const vals: (string | number | null)[] = []
      for (const key of ['title', 'claudeSessionId', 'cwd', 'provider'] as const) {
        if (key in patch) {
          sets.push(`${key} = ?`)
          vals.push(patch[key] ?? null)
        }
      }
      if (!sets.length) return true
      vals.push(id)
      db.prepare(`UPDATE chats SET ${sets.join(', ')} WHERE id = ?`).run(...vals)
      return true
    }
  )

  ipcMain.handle('chat:set-model', (_e, chatId: string, model: string | null) => {
    setChatModel(chatId, model)
  })
  ipcMain.handle('chat:get-model', (_e, chatId: string) => getChatModel(chatId))
  ipcMain.handle('chat:get-auto-pick', (_e, chatId: string) =>
    readAutoPick(kvGet(AUTO_PICK_KEY + chatId))
  )
  ipcMain.handle('chat:load', async (_e, chatId: string) => (await loadTranscript(chatId)).json)
  ipcMain.handle('chat:load-snapshot', (_e, chatId: string) => loadTranscript(chatId))
  ipcMain.handle('chat:load-from', (_e, chatId: string, from: number) =>
    loadTranscriptTail(chatId, from)
  )
  ipcMain.on('chat:append-early', (_e, chatId: string, items: unknown[]) => {
    if (chatId && Array.isArray(items)) void appendChatItems(chatId, items).catch(() => undefined)
  })
  ipcMain.handle('chat:sent-log', (_e, chatId: string) => sentLog(chatId))
  ipcMain.handle('chat:log-around', (_e, chatId: string, seq: number) => logAround(chatId, seq))
  ipcMain.handle('chat:load-tail', (_e, chatId: string) => readTranscriptTail(chatId))
  ipcMain.handle('chat:save-patch', async (_e, chatId: string, patch: TranscriptPatch) => {
    const ack = await saveTranscriptPatch(chatId, patch)
    db.prepare('UPDATE chats SET updatedAt=? WHERE id=?').run(Date.now(), chatId)
    return ack
  })
  // Compatibility for old callers; no renderer autosave sends a complete blob anymore.
  ipcMain.on('chat:save', (_e, chatId: string, data: string) => {
    if (!chatId) return
    void transcriptRequest('replace', chatId, data).catch((error) =>
      console.error('Transcript save failed', error)
    )
  })
  // Wipes one chat's transcript in place (used by Retry-style resets), which is
  // no longer how "New chat" works — that creates a sibling instead.
  ipcMain.on('chat:clear', (_e, chatId: string) => clearChat(chatId))

  // Browsing history — powers omnibar autocomplete.
  ipcMain.on('history:record', (_e, url: string, title: string, at: number) => {
    if (!/^https?:\/\//i.test(url)) return
    db.prepare(
      `INSERT INTO history (url, title, visitCount, lastVisit) VALUES (?, ?, 1, ?)
       ON CONFLICT(url) DO UPDATE SET
         visitCount = visitCount + 1,
         lastVisit = excluded.lastVisit,
         title = COALESCE(NULLIF(excluded.title, ''), title)`
    ).run(url, title || '', at)
  })
  ipcMain.handle('history:search', (_e, query: string, limit = 6) => {
    const q = `%${query.trim()}%`
    return db
      .prepare(
        `SELECT url, title FROM history
         WHERE url LIKE ? OR title LIKE ?
         ORDER BY visitCount DESC, lastVisit DESC LIMIT ?`
      )
      .all(q, q, limit) as { url: string; title: string }[]
  })

  ipcMain.handle(
    'store:updateWorkspace',
    (_e, id: string, patch: Partial<Pick<Workspace, 'browserUrl' | 'lastSessionId' | 'name'>>) => {
      const cur = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as
        Workspace | undefined
      if (!cur) return getTree()
      db.prepare(
        'UPDATE workspaces SET browserUrl = ?, lastSessionId = ?, name = ? WHERE id = ?'
      ).run(
        patch.browserUrl !== undefined ? patch.browserUrl : cur.browserUrl,
        patch.lastSessionId !== undefined ? patch.lastSessionId : cur.lastSessionId,
        patch.name ?? cur.name,
        id
      )
      return getTree()
    }
  )

  ipcMain.handle(
    'store:moveWorkspace',
    (_e, workspaceId: string, toGroupId: string, toIndex: number) => {
      moveWorkspaceToGroup(workspaceId, toGroupId, toIndex)
      return getTree()
    }
  )

  ipcMain.handle('store:moveGroup', (_e, groupId: string, toIndex: number) => {
    moveGroupTo(groupId, toIndex)
    return getTree()
  })
}

/**
 * Archive or bring back chats (chat-archive.ts), and tell everyone who lists them: every window
 * (`chat:archived`, then the lists reload) and the phone (its list carries `archived`). The one
 * path for the menu, the hover ⋯, ⌘K, the Archived view, the phone and a message that brings an
 * archived chat back. Returns the ids that changed.
 */
export function archiveChats(chatIds: readonly string[], archived: boolean): string[] {
  const changed = setChatsArchived(db, chatIds, archived)
  if (!changed.length) return changed
  broadcastToWindows('chat:archived', { chatIds: changed, archived })
  broadcastToWindows('projects:changed', {})
  void import('./companion').then(({ pushChats }) => pushChats()).catch(() => undefined)
  return changed
}

/** True while the chat is archived. */
export function isChatArchived(chatId: string): boolean {
  return chatIsArchived(db, chatId)
}

/** The Archived view's list: the active workspace's archived chats, newest archived first. */
export function archivedChats(): ArchivedChat[] {
  return listArchivedChats(db, activeSpaceId(), DESKTOP_WORKSPACE_ID)
}

/**
 * Archive or bring back a whole project (chat-archive.ts). Whether it may be archived now (nothing
 * running) is the caller's check (index.ts `archiveProjectChecked`), which knows the live agents.
 * Tells every window (`project:archived`, then the tree reloads) and the phone.
 */
export function archiveProject(workspaceId: string, archived: boolean): boolean {
  if (!setProjectArchived(db, workspaceId, archived, DESKTOP_WORKSPACE_ID)) return false
  const name = getWorkspace(workspaceId)?.name ?? 'Project'
  broadcastToWindows('project:archived', { workspaceId, name, archived })
  broadcastToWindows('projects:changed', {})
  void import('./companion')
    .then((c) => {
      c.pushChats()
      c.pushTree()
    })
    .catch(() => undefined)
  return true
}

export function isProjectArchived(workspaceId: string): boolean {
  return projectIsArchived(db, workspaceId)
}

/** The Archived view's Projects. */
export function archivedProjects(): ArchivedProject[] {
  return listArchivedProjects(db, activeSpaceId())
}
