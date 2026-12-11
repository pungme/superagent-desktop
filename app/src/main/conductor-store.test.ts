import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import {
  clearMarks,
  closeSession,
  getHandMark,
  setState,
  conductorMarks,
  forget,
  memoryIndex,
  recall,
  remember,
  conductorOfMain,
  conductorOfWorker,
  connectChat,
  disconnectChat,
  enableConductor,
  findSession,
  getConductor,
  listSessions,
  listUnlinked,
  markSeen,
  nextTicket,
  reopenSession,
  removeConductor,
  restoreConductor,
  seenAtOf,
  setRouting,
  setSessionIcon,
  setSummary
} from './conductor-store'

let db: Database.Database
let n = 0
const addChat = (ws: string, title: string | null = null): string => {
  const id = `c${++n}`
  db.prepare(
    'INSERT INTO chats (id, workspaceId, title, updatedAt, incognito) VALUES (?, ?, ?, ?, 0)'
  ).run(id, ws, title, n)
  return id
}

beforeEach(() => {
  n = 0
  db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, conductorChatId TEXT,
      conductorNextTicket INTEGER NOT NULL DEFAULT 101, conductorRouting TEXT NOT NULL DEFAULT 'confirm');
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER,
      incognito INTEGER NOT NULL DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT,
      conductorKeepOff INTEGER NOT NULL DEFAULT 0, conductorNudges INTEGER NOT NULL DEFAULT 0, conductorNudgedAt INTEGER, conductorKeepNote TEXT, conductorReview TEXT, conductorReviewOf TEXT, conductorState TEXT, conductorStateWhy TEXT, conductorStateBy TEXT, conductorStateVersion INTEGER, conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT, conductorSeenAt INTEGER);
    INSERT INTO workspaces (id) VALUES ('w1'), ('w2');
  `)
})

describe('conductor rows', () => {
  it('is off until enabled, and enabling twice keeps the one Main', () => {
    expect(getConductor(db, 'w1')).toBeNull()
    const a = enableConductor(db, 'w1', { makeMain: () => addChat('w1') })
    const b = enableConductor(db, 'w1', { makeMain: () => addChat('w1') })
    expect(b.chatId).toBe(a.chatId)
    expect(conductorOfMain(db, a.chatId)?.workspaceId).toBe('w1')
    expect(db.prepare('SELECT title FROM chats WHERE id = ?').get(a.chatId)).toEqual({
      title: 'Main'
    })
    expect(db.prepare('SELECT COUNT(*) AS n FROM chats').get()).toEqual({ n: 1 })
  })

  it('connects existing chats and numbers them from 101, per project', () => {
    const x = addChat('w1', 'X')
    const y = addChat('w1', 'Y')
    const other = addChat('w2', 'Other')
    enableConductor(db, 'w1', { adoptChatIds: [x, y], makeMain: () => addChat('w1') })
    enableConductor(db, 'w2', { adoptChatIds: [other], makeMain: () => addChat('w2') })
    const s = listSessions(db, 'w1')
    expect(s.map((r) => [r.title, r.ticket])).toEqual([
      ['X', 101],
      ['Y', 102]
    ])
    expect(listSessions(db, 'w2')[0].ticket).toBe(101)
    expect(getConductor(db, 'w1')?.nextTicket).toBe(103)
  })

  it('keeps the icon the Conductor set, and clears it back to the guess', () => {
    const x = addChat('w1', 'X')
    enableConductor(db, 'w1', { adoptChatIds: [x], makeMain: () => addChat('w1') })
    expect(listSessions(db, 'w1')[0].icon).toBeNull()
    setSessionIcon(db, x, 'release')
    expect(listSessions(db, 'w1')[0].icon).toBe('release')
    setSessionIcon(db, x, null)
    expect(listSessions(db, 'w1')[0].icon).toBeNull()
    // Only a session's row: a chat that is not connected is left alone.
    const loose = addChat('w1', 'Loose')
    setSessionIcon(db, loose, 'bug')
    expect(db.prepare('SELECT conductorIcon FROM chats WHERE id = ?').get(loose)).toEqual({
      conductorIcon: null
    })
  })

  it('refuses a chat of another project and the Main itself', () => {
    const c = enableConductor(db, 'w1', { makeMain: () => addChat('w1') })
    const foreign = addChat('w2')
    expect(connectChat(db, 'w1', foreign)).toBeNull()
    expect(connectChat(db, 'w1', c.chatId)).toBeNull()
    expect(connectChat(db, 'w1', 'nope')).toBeNull()
  })

  it('keeps a ticket through disconnect and connect, and through close and reopen', () => {
    const c = enableConductor(db, 'w1', { makeMain: () => addChat('w1') })
    const x = addChat('w1', 'X')
    expect(connectChat(db, 'w1', x)).toBe(101)
    expect(conductorOfWorker(db, x)?.chatId).toBe(c.chatId)
    disconnectChat(db, x)
    expect(conductorOfWorker(db, x)).toBeNull()
    expect(listUnlinked(db, 'w1').map((r) => r.chatId)).toEqual([x])
    expect(connectChat(db, 'w1', x)).toBe(101)
    expect(closeSession(db, x, 5)).toBe(true)
    expect(listSessions(db, 'w1')).toHaveLength(0)
    expect(listSessions(db, 'w1', { includeClosed: true })[0].closedAt).toBe(5)
    expect(reopenSession(db, x)).toBe(true)
    expect(listSessions(db, 'w1')[0].ticket).toBe(101)
  })

  it('only a connected chat can be closed', () => {
    enableConductor(db, 'w1', { makeMain: () => addChat('w1') })
    expect(closeSession(db, addChat('w1'))).toBe(false)
  })

  it('hands out increasing tickets', () => {
    enableConductor(db, 'w1', { makeMain: () => addChat('w1') })
    expect([nextTicket(db, 'w1'), nextTicket(db, 'w1'), nextTicket(db, 'w1')]).toEqual([
      101, 102, 103
    ])
  })

  it('stores the routing mode and a session summary, and finds a session by ticket', () => {
    enableConductor(db, 'w1', { makeMain: () => addChat('w1') })
    expect(setRouting(db, 'w1', 'auto')).toBe(true)
    expect(getConductor(db, 'w1')?.routing).toBe('auto')
    expect(setRouting(db, 'w2', 'auto')).toBe(false)
    const x = addChat('w1', 'X')
    connectChat(db, 'w1', x)
    setSummary(db, x, 'Waiting for review')
    expect(findSession(db, 'w1', { ticket: 101 })?.summary).toBe('Waiting for review')
    expect(findSession(db, 'w1', { chatId: x })?.ticket).toBe(101)
    expect(findSession(db, 'w1', { ticket: 999 })).toBeUndefined()
  })

  it('marks the Main and each session for clients that only see the chat list', () => {
    const c = enableConductor(db, 'w1', { makeMain: () => addChat('w1') })
    const x = addChat('w1', 'X')
    const y = addChat('w1', 'Y')
    const plain = addChat('w1', 'Plain')
    connectChat(db, 'w1', x)
    connectChat(db, 'w1', y)
    closeSession(db, y, 5)
    const m = conductorMarks(db)
    expect(m.get(c.chatId)).toEqual({ conductor: 'main' })
    expect(m.get(x)).toEqual({ conductor: 'session', ticket: 101 })
    expect(m.get(y)).toEqual({ conductor: 'session', ticket: 102, closed: true })
    expect(m.has(plain)).toBe(false)
  })

  it("keeps Main's memory per project: one entry per key, recall by words or kind, forget", () => {
    remember(db, 'w1', 'auth flow', 'decision', 'Magic links only, no passwords', 1)
    remember(db, 'w1', 'campaign table', 'structure', 't800_campaigns: id, status, deleted', 2)
    remember(db, 'w2', 'other', 'fact', 'not mine', 3)
    // Saving the same key again updates it.
    remember(db, 'w1', 'auth flow', 'decision', 'Magic links and Google', 4)
    expect(recall(db, 'w1').map((r) => r.key)).toEqual(['auth flow', 'campaign table'])
    expect(recall(db, 'w1', { query: 'google' })[0].text).toBe('Magic links and Google')
    expect(recall(db, 'w1', { query: 'status deleted' }).map((r) => r.key)).toEqual([
      'campaign table'
    ])
    expect(recall(db, 'w1', { kind: 'structure' })).toHaveLength(1)
    expect(memoryIndex(db, 'w1')).toContain('[structure] campaign table')
    expect(memoryIndex(db, 'w1')).not.toContain('not mine')
    expect(forget(db, 'w1', 'auth flow')).toBe(true)
    expect(forget(db, 'w1', 'auth flow')).toBe(false)
    expect(recall(db, 'w1')).toHaveLength(1)
    expect(memoryIndex(db, 'w3')).toBe('')
  })
})

describe('memory keys are one per topic', () => {
  it('saving a key again in another case updates it instead of adding a copy', () => {
    remember(db, 'w1', 'Sidebar', 'decision', 'own section', 1)
    remember(db, 'w1', ' sidebar ', 'decision', 'own section, no tabs', 2)
    const rows = recall(db, 'w1', { query: 'sidebar' })
    expect(rows).toHaveLength(1)
    expect(rows[0].key).toBe('Sidebar')
    expect(rows[0].text).toBe('own section, no tabs')
    expect(forget(db, 'w1', 'SIDEBAR')).toBe(true)
    expect(recall(db, 'w1', { query: 'sidebar' })).toHaveLength(0)
  })
})

describe('hand-set states (sticky until a new turn)', () => {
  const setup = (): string => {
    const x = addChat('w1', 'X')
    enableConductor(db, 'w1', { adoptChatIds: [x], makeMain: () => addChat('w1') })
    return x
  }

  it('keeps the note and when it was set, for a person or the Conductor only', () => {
    const x = setup()
    setState(db, x, {
      state: 'later',
      why: 'marked later by you',
      by: 'person',
      version: 3,
      note: '  still need the iPad check ',
      at: 1234
    })
    const r = listSessions(db, 'w1')[0]
    expect(r.saved).toMatchObject({
      state: 'later',
      by: 'person',
      note: 'still need the iPad check',
      at: 1234
    })
    expect(getHandMark(db, x)?.state).toBe('later')
    // A judged state carries no note or time and is not a mark.
    setState(db, x, { state: 'done', why: 'status line: DONE', by: 'agent', version: 3, note: 'x' })
    expect(listSessions(db, 'w1')[0].saved?.note).toBeUndefined()
    expect(getHandMark(db, x)).toBeNull()
  })

  it('a new turn (clearMarks) drops the mark, its note and its time; a judged state stays', () => {
    const x = setup()
    setState(db, x, { state: 'later', why: 'w', by: 'conductor', version: 3, note: 'n' })
    clearMarks(db, x)
    expect(getHandMark(db, x)).toBeNull()
    expect(
      db
        .prepare('SELECT conductorStateNote AS n, conductorStateAt AS a FROM chats WHERE id = ?')
        .get(x)
    ).toEqual({ n: '', a: null })
    setState(db, x, { state: 'done', why: 'status line: DONE', by: 'agent', version: 3 })
    clearMarks(db, x)
    expect(listSessions(db, 'w1')[0].saved?.state).toBe('done')
  })
})

describe('seen: when the person last looked at a chat', () => {
  it('is empty until they look, then only moves forward', () => {
    enableConductor(db, 'w1', { makeMain: () => addChat('w1') })
    const x = addChat('w1')
    expect(seenAtOf(db, x)).toBeNull()
    markSeen(db, x, 1000)
    expect(seenAtOf(db, x)).toBe(1000)
    markSeen(db, x, 500)
    expect(seenAtOf(db, x)).toBe(1000)
    markSeen(db, x, 2000)
    expect(seenAtOf(db, x)).toBe(2000)
  })
})

describe('removing a Conductor', () => {
  const title = (id: string): string | null =>
    (db.prepare('SELECT title FROM chats WHERE id = ?').get(id) as { title: string | null }).title
  const setup = (): { main: string; a: string; b: string; plain: string } => {
    const main = enableConductor(db, 'w1', { makeMain: () => addChat('w1') }).chatId
    const a = addChat('w1', 'Fix the header')
    const b = addChat('w1', 'Old work')
    const plain = addChat('w1', 'My own chat')
    connectChat(db, 'w1', a)
    connectChat(db, 'w1', b)
    closeSession(db, b, 5)
    return { main, a, b, plain }
  }

  it('ends it: no Main, agents let go with their tickets, chats and titles kept apart from Main', () => {
    const { main, a, b, plain } = setup()
    const snap = removeConductor(db, 'w1', { now: 9, renameMainTo: 'Earlier Conductor (Dec 1)' })
    expect(snap).toEqual({
      workspaceId: 'w1',
      mainChatId: main,
      mainTitle: 'Main',
      agentIds: [a, b],
      at: 9
    })
    expect(getConductor(db, 'w1')).toBeNull()
    expect(conductorOfMain(db, main)).toBeNull()
    expect(conductorOfWorker(db, a)).toBeNull()
    // Every chat is still there; nothing is deleted.
    expect((db.prepare('SELECT COUNT(*) AS n FROM chats').get() as { n: number }).n).toBe(4)
    expect(title(main)).toBe('Earlier Conductor (Dec 1)')
    expect(title(plain)).toBe('My own chat')
    // Tickets and the closed mark stay with them, as a disconnect does.
    const rows = db
      .prepare('SELECT id, ticketNumber, conductorClosedAt, conductorParentId FROM chats WHERE id IN (?, ?)')
      .all(a, b) as { id: string; ticketNumber: number; conductorClosedAt: number | null; conductorParentId: string | null }[]
    expect(rows.map((r) => [r.ticketNumber, r.conductorClosedAt, r.conductorParentId])).toEqual([
      [101, null, null],
      [102, 5, null]
    ])
    // The phone's marks: nothing is a Main or an agent any more.
    expect(conductorMarks(db).size).toBe(0)
    // Another project's Conductor is untouched.
    expect(removeConductor(db, 'w2')).toBeNull()
  })

  it('Undo puts back the same Main, its title and its agents', () => {
    const { main, a, b } = setup()
    const snap = removeConductor(db, 'w1', { renameMainTo: 'Earlier Conductor (Dec 1)' })!
    expect(restoreConductor(db, snap)).toBe(true)
    expect(getConductor(db, 'w1')?.chatId).toBe(main)
    expect(title(main)).toBe('Main')
    expect(listSessions(db, 'w1', { includeClosed: true }).map((r) => [r.chatId, r.ticket])).toEqual([
      [a, 101],
      [b, 102]
    ])
    expect(listSessions(db, 'w1').map((r) => r.chatId)).toEqual([a])
  })

  it('a fresh Conductor started since wins over a late Undo; a deleted Main cannot come back', () => {
    const { a } = setup()
    const snap = removeConductor(db, 'w1')!
    const fresh = enableConductor(db, 'w1', { makeMain: () => addChat('w1') })
    expect(fresh.chatId).not.toBe(snap.mainChatId)
    expect(restoreConductor(db, snap)).toBe(false)
    expect(getConductor(db, 'w1')?.chatId).toBe(fresh.chatId)
    // The old agents are free to be connected to the new one.
    expect(listUnlinked(db, 'w1').map((c) => c.chatId)).toContain(a)

    const snap2 = removeConductor(db, 'w1')!
    db.prepare('DELETE FROM chats WHERE id = ?').run(snap2.mainChatId)
    expect(restoreConductor(db, snap2)).toBe(false)
    expect(getConductor(db, 'w1')).toBeNull()
  })

  it('an agent connected elsewhere meanwhile is left where it is', () => {
    const { a, b } = setup()
    const snap = removeConductor(db, 'w1')!
    db.prepare('UPDATE chats SET conductorParentId = ? WHERE id = ?').run('other', b)
    expect(restoreConductor(db, snap)).toBe(true)
    expect(conductorOfWorker(db, a)?.workspaceId).toBe('w1')
    expect(
      (db.prepare('SELECT conductorParentId AS p FROM chats WHERE id = ?').get(b) as { p: string }).p
    ).toBe('other')
  })
})
