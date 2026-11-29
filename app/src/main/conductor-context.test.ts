import { describe, it, expect, vi, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** What survives compaction: decisions in the state block, and the pictures the person sent. */
const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./prompts', () => ({ setConductorProbe: () => undefined }))
vi.mock('./store', () => ({
  getDb: () => h.db,
  getChat: () => ({ cwd: null, title: 'x' }),
  getWorkspace: () => ({ name: 'proj', path: '' }),
  createChat: () => 'x',
  listChatEvents: () => [],
  lastChatPreview: () => null,
  markPendingBranch: () => undefined,
  setChatTitle: () => undefined,
  tailChatEvents: () => [],
  openCards: () => []
}))

const { conductorTurnPrefix, remindOfPromises } = await import('./conductor-tools')
const { noteAttachments } = await import('./attachment-log')
const { enableConductor, remember, connectChat } = await import('./conductor-store')
const { promiseKey, formatPromise } = await import('../shared/conductor-promises')
const { conductorPrompt } = await import('../shared/conductor')

beforeEach(() => {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, conductorChatId TEXT,
      conductorNextTicket INTEGER NOT NULL DEFAULT 101, conductorRouting TEXT NOT NULL DEFAULT 'confirm');
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER,
      incognito INTEGER NOT NULL DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT, conductorKeepOff INTEGER NOT NULL DEFAULT 0,
      conductorNudges INTEGER NOT NULL DEFAULT 0, conductorKeepNote TEXT);
    INSERT INTO workspaces (id) VALUES ('w1');
    INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1);
  `)
  h.db = db
  enableConductor(db, 'w1', { makeMain: () => 'main' })
})

describe('Main keeps its context', () => {
  it('puts the newest decisions and preferences in the state block', () => {
    remember(
      h.db as never,
      'w1',
      'sidebar',
      'decision',
      'Agents list gets its own section, no tabs'
    )
    remember(h.db as never, 'w1', 'tone', 'preference', 'Short answers, no option menus')
    remember(h.db as never, 'w1', 'schema', 'structure', 'campaigns table has id, status')
    const p = conductorTurnPrefix('main', 'hello')
    expect(p).toContain('Recent decisions and directions')
    expect(p).toContain('- sidebar: Agents list gets its own section')
    expect(p).toContain('- tone: Short answers')
    expect(p).not.toContain('- schema:') // a structure is in the index, not in the digest
  })

  it('lists a picture sent on its own, so Main can Read it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cond-att-'))
    const file = join(dir, 'paste-1.png')
    writeFileSync(file, 'x')
    noteAttachments('main', '', [file])
    const p = conductorTurnPrefix('main', '')
    expect(p).toContain('Pictures the person sent earlier')
    expect(p).toContain(`${file} (no text)`)
  })

  it('drops a picture whose file is gone, and ignores chats that are not a Main', () => {
    noteAttachments('main', 'look', ['/nonexistent/paste-9.png'])
    noteAttachments('other', 'x', ['/tmp/x.png'])
    expect(conductorTurnPrefix('main', '')).not.toContain('Pictures the person sent earlier')
  })

  it('shows open promises on every message, and a finished session reminds Main of its own', async () => {
    const db = h.db as Database.Database
    db.prepare(
      "INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('wk', 'w1', 'Sidebar shots', 2)"
    ).run()
    connectChat(db as never, 'w1', 'wk') // becomes #101
    const what = 'Show the sidebar screenshots'
    remember(
      db as never,
      'w1',
      promiseKey(what),
      'promise',
      formatPromise({
        what,
        waitingOn: '#101',
        doneWhen: 'the screenshots are saved in its folder'
      })
    )
    const p = conductorTurnPrefix('main', 'where is the screenshot?')
    expect(p).toContain('Open promises')
    expect(p).toContain('Show the sidebar screenshots (waiting on: #101')

    const said: { chat: string; text: string }[] = []
    await remindOfPromises('wk', async (chat, text) => (said.push({ chat, text }), { ok: true }))
    expect(said).toHaveLength(1)
    expect(said[0].chat).toBe('main')
    expect(said[0].text).toContain('You promised: "Show the sidebar screenshots"')
    expect(said[0].text).toContain('close the promise')

    // A session nothing waits on says nothing.
    db.prepare(
      "INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('wk2', 'w1', 'Other', 3)"
    ).run()
    connectChat(db as never, 'w1', 'wk2')
    await remindOfPromises('wk2', async (chat, text) => (said.push({ chat, text }), { ok: true }))
    expect(said).toHaveLength(1)
  })

  it('teaches Main to follow through', () => {
    const p = conductorPrompt('auto')
    expect(p).toContain('Follow through without being asked')
    expect(p).toContain('conductor_promise')
    expect(p).toContain('conductor_close_promise')
    expect(p).toContain('show screenshots inline as markdown images')
    expect(p).toContain('answer from the promise list first')
    expect(p).toContain('A promise marked STALE gets a one-line status')
  })

  it('tells Main to open attachments, save decisions at once and recall before answering', () => {
    const p = conductorPrompt('confirm')
    expect(p).toContain('Read the saved image path before you answer')
    expect(p).toContain('never say there is no attachment')
    expect(p).toContain('conductor_remember the moment you hear it')
    expect(p).toContain('conductor_recall it')
  })
})
