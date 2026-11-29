import { describe, it, expect, beforeEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { createKeeper, MAX_LOAD_WAITS } from './conductor-keepgoing'
import { connectChat, enableConductor } from './conductor-store'

/** While the Mac is loaded, the Conductor does not keep sessions going: the nudge waits. */
let db: Database.Database
let sent: string[]
let loaded: boolean
let keeper: ReturnType<typeof createKeeper>

beforeEach(() => {
  vi.useFakeTimers()
  db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, conductorChatId TEXT,
      conductorNextTicket INTEGER NOT NULL DEFAULT 101, conductorRouting TEXT NOT NULL DEFAULT 'confirm');
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER,
      incognito INTEGER NOT NULL DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT, conductorKeepOff INTEGER NOT NULL DEFAULT 0,
      conductorNudges INTEGER NOT NULL DEFAULT 0, conductorKeepNote TEXT, conductorReview TEXT, conductorReviewOf TEXT);
    INSERT INTO workspaces (id) VALUES ('w1');
    INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1), ('wk', 'w1', 'Fix header', 2);
  `)
  enableConductor(db, 'w1', { makeMain: () => 'main' })
  connectChat(db, 'w1', 'wk')
  sent = []
  loaded = true
  keeper = createKeeper({
    db: () => db,
    isGenerating: () => false,
    hasOpenApproval: () => false,
    send: async (chatId, text) => {
      sent.push(text)
      keeper.onEvent(chatId, { kind: 'user', text })
      return { ok: true }
    },
    tellMain: async () => ({ ok: true }),
    stopped: () => false,
    changed: () => undefined,
    delayMs: 1000,
    loaded: () => loaded,
    loadRetryMs: 10_000
  })
})

async function idleAsking(): Promise<void> {
  keeper.onEvent('wk', { kind: 'tool' })
  keeper.onEvent('wk', {
    kind: 'assistant',
    text: 'Fixed the home page. Want me to continue with the other pages?'
  })
  keeper.onEvent('wk', { kind: 'turn_end', ok: true })
  await vi.advanceTimersByTimeAsync(1100)
}

describe('keep going waits while the Mac is loaded', () => {
  it('holds the nudge, then sends it once the load falls', async () => {
    await idleAsking()
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(sent).toEqual([])
    loaded = false
    await vi.advanceTimersByTimeAsync(10_000)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatch(/^\[Conductor\] Yes, continue/)
  })

  it('a Mac that stays loaded still gets it, after MAX_LOAD_WAITS looks', async () => {
    await idleAsking()
    await vi.advanceTimersByTimeAsync(10_000 * (MAX_LOAD_WAITS + 1))
    expect(sent).toHaveLength(1)
  })

  it('a finished session is not held (nothing would be sent anyway)', async () => {
    keeper.onEvent('wk', { kind: 'assistant', text: 'All pages fixed, tests pass, pushed.' })
    keeper.onEvent('wk', { kind: 'turn_end', ok: true })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent).toEqual([])
  })
})

describe('a person writing while a nudge waits for the load', () => {
  it('drops the held check: the new turn is judged on its own, once', async () => {
    await idleAsking()
    expect(sent).toEqual([])
    // The person writes; a long new turn runs past the load retry.
    keeper.onEvent('wk', { kind: 'user', text: 'Also fix the footer' })
    keeper.onEvent('wk', { kind: 'tool' })
    await vi.advanceTimersByTimeAsync(15_000)
    keeper.onEvent('wk', {
      kind: 'assistant',
      text: 'Footer fixed too. Want me to continue with the header?'
    })
    loaded = false
    keeper.onEvent('wk', { kind: 'turn_end', ok: true })
    await vi.advanceTimersByTimeAsync(1100)
    expect(sent).toHaveLength(1) // one nudge, for the new turn, judged on its real reply
    expect(sent[0]).toMatch(/^\[Conductor\] Yes, continue/)
  })
})
