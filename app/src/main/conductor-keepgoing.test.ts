import { describe, it, expect, beforeEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { createKeeper } from './conductor-keepgoing'
import { connectChat, enableConductor, listSessions, setKeepOff } from './conductor-store'

/** A real idle-session scenario over an in-memory store: turns end, the keeper reads them and acts. */
let db: Database.Database
let sent: { chatId: string; text: string }[]
let toldMain: string[]
let generating: Set<string>
let stopped: Set<string>
let tellOk = true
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
      conductorNudges INTEGER NOT NULL DEFAULT 0, conductorNudgedAt INTEGER, conductorKeepNote TEXT, conductorReview TEXT, conductorReviewOf TEXT, conductorState TEXT, conductorStateWhy TEXT, conductorStateBy TEXT, conductorStateVersion INTEGER, conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT);
    INSERT INTO workspaces (id) VALUES ('w1');
    INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1), ('wk', 'w1', 'Fix header', 2);
  `)
  enableConductor(db, 'w1', { makeMain: () => 'main' })
  connectChat(db, 'w1', 'wk')
  sent = []
  toldMain = []
  tellOk = true
  generating = new Set()
  stopped = new Set()
  keeper = createKeeper({
    db: () => db,
    isGenerating: (id) => generating.has(id),
    hasOpenApproval: () => false,
    send: async (chatId, text) => {
      sent.push({ chatId, text })
      // The nudge lands in the session as the person's message, like the real log does.
      keeper.onEvent(chatId, { kind: 'user', text })
      return { ok: true }
    },
    tellMain: async (_m, text) => {
      toldMain.push(text)
      return { ok: tellOk }
    },
    stopped: (id) => stopped.has(id),
    isLimitText: (t) => /hit your .*limit/i.test(t),
    changed: () => undefined,
    delayMs: 1000
  })
})

/** A worker turn: some tool calls, a final reply, then the turn ends and a second passes. */
async function turn(reply: string, tools = 2, ok = true): Promise<void> {
  for (let i = 0; i < tools; i++) keeper.onEvent('wk', { kind: 'tool' })
  keeper.onEvent('wk', { kind: 'assistant', text: reply })
  keeper.onEvent('wk', { kind: 'turn_end', ok })
  await vi.advanceTimersByTimeAsync(1100)
}
const row = (): { n: number; off: boolean; note: string } => {
  const s = listSessions(db, 'w1')[0]
  return { n: s.nudges, off: s.keepOff, note: s.keepNote }
}

describe('Conductor keeps a worker session going', () => {
  it('sends "continue" when it stops on a "want me to continue?", and counts it', async () => {
    keeper.onEvent('wk', { kind: 'user', text: 'Fix the header everywhere' })
    await turn('Fixed the home page. Want me to continue with the other pages?')
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toMatch(/^\[Conductor\] Yes, continue/)
    expect(row().n).toBe(1)
    // When, for the card's "nudged 1×" tooltip.
    expect(listSessions(db, 'w1')[0].nudgedAt).toBeGreaterThan(Date.now() - 5000)
    expect(toldMain).toEqual([])
  })

  it('says it is about to look (Waiting) between the turn end and its check, not after a finish', async () => {
    keeper.onEvent('wk', { kind: 'assistant', text: 'All pages fixed, tests pass, pushed.' })
    keeper.onEvent('wk', { kind: 'turn_end', ok: true })
    expect(keeper.pending('wk')).toBe(true)
    await vi.advanceTimersByTimeAsync(1100)
    expect(sent).toHaveLength(0)
    expect(keeper.pending('wk')).toBe(false)
    expect(keeper.pending('other')).toBe(false)
  })

  it('stops at the end: a finished job is left alone', async () => {
    await turn('Fixed the home page. Want me to continue with the other pages?')
    await turn('All pages fixed, tests pass, pushed.')
    expect(sent).toHaveLength(1)
    expect(row().n).toBe(1)
  })

  it('does not push on a decision or credentials: tells Main once, notes it on the session', async () => {
    await turn('I need your API key for the mail service before I can go on.')
    expect(sent).toEqual([])
    expect(toldMain).toHaveLength(1)
    expect(toldMain[0]).toContain('Fix header')
    expect(row().note).toMatch(/^Needs you: it needs credentials/)
    await turn('I still need your API key for the mail service.')
    expect(toldMain).toHaveLength(1)
  })

  it('tries again to tell Main when the first telling failed', async () => {
    tellOk = false
    await turn('I need your API key for the mail service before I can go on.')
    tellOk = true
    await turn('I still need your API key for the mail service.')
    expect(toldMain).toHaveLength(2)
    await turn('I still need your API key for the mail service.')
    expect(toldMain).toHaveLength(2)
  })

  it('a lost echo of our nudge does not eat the next message from the person', async () => {
    await turn('Want me to continue?')
    vi.setSystemTime(Date.now() + 60_000)
    keeper.onEvent('wk', { kind: 'user', text: 'a message from the person' })
    // fresh run: the cap starts again
    for (let i = 0; i < 6; i++) await turn(`Step ${'c'.repeat(i + 1)} done. Shall I proceed?`)
    expect(sent.length).toBe(7)
  })

  it('respects the per-session switch', async () => {
    expect(setKeepOff(db, 'wk', true)).toBe(true)
    await turn('Want me to continue?')
    expect(sent).toEqual([])
    expect(row().off).toBe(true)
    setKeepOff(db, 'wk', false)
    await turn('Want me to continue?')
    expect(sent).toHaveLength(1)
  })

  it('caps the nudges, then tells the person', async () => {
    for (let i = 0; i < 10; i++) await turn(`Step ${'a'.repeat(i + 1)} done. Shall I proceed?`)
    expect(sent).toHaveLength(6)
    expect(row().n).toBe(6)
    expect(toldMain).toHaveLength(1)
    expect(row().note).toMatch(/^Stopped:/)
  })

  it('stops a loop with no progress', async () => {
    for (let i = 0; i < 5; i++) await turn('Shall I proceed?', 0)
    expect(sent.length).toBeLessThanOrEqual(3)
    expect(toldMain).toHaveLength(1)
  })

  it('the person writing starts a new run with fresh limits', async () => {
    for (let i = 0; i < 6; i++) await turn(`Step ${'b'.repeat(i + 1)} done. Shall I proceed?`)
    keeper.onEvent('wk', { kind: 'user', text: 'ok carry on please' })
    await turn('Another step done. Shall I proceed?')
    expect(sent).toHaveLength(7)
  })

  it('does not nudge a turn that ended on the usage-limit message (the account switch resends)', async () => {
    await turn("You've hit your 5-hour limit · resets 5pm. Want me to continue?")
    expect(sent).toHaveLength(0)
    expect(toldMain).toHaveLength(0)
  })

  it('does not nudge a stopped, failed, still-working or closed session', async () => {
    stopped.add('wk')
    await turn('Want me to continue?')
    stopped.clear()
    await turn('Want me to continue?', 2, false)
    generating.add('wk')
    await turn('Want me to continue?')
    generating.clear()
    db.prepare('UPDATE chats SET conductorClosedAt = 5 WHERE id = ?').run('wk')
    await turn('Want me to continue?')
    expect(sent).toEqual([])
  })

  it('ignores chats that are not sessions', async () => {
    keeper.onEvent('other', { kind: 'assistant', text: 'Want me to continue?' })
    keeper.onEvent('other', { kind: 'turn_end', ok: true })
    await vi.advanceTimersByTimeAsync(1100)
    expect(sent).toEqual([])
  })
})

describe('what starts a new run', () => {
  /** Different words each time, or the loop stop (not the cap) would end it. */
  const names = 'home about pricing contact blog careers press legal docs help team shop'.split(' ')
  const stopsAt = async (between: (i: number) => void): Promise<number> => {
    keeper.onEvent('wk', { kind: 'user', text: 'Fix the header everywhere' })
    for (let i = 0; i < names.length; i++) {
      await turn(`Fixed the ${names[i]} page. Want me to continue with the other pages?`)
      between(i)
    }
    return sent.length
  }

  it.each([
    ['a stall resume', { text: '[Conductor] Continue from where you stopped: cut.', source: 'superagent' }],
    ['a notice with no prefix', { text: 'The build you waited for is done.', source: 'superagent' }],
    ['an older notice with no source', { text: '[Superagent] The simulator is free.' }],
    ['a bare "continue" from the Conductor', { text: 'Yes, please continue.', via: 'conductor' }]
  ])('%s does not: the cap still holds', async (_n, msg) => {
    const n = await stopsAt((i) => {
      if (i % 3 === 2) keeper.onEvent('wk', { kind: 'user', ...msg })
    })
    expect(n).toBe(6)
    expect(toldMain.some((t) => t.includes('already sent it on 6 times'))).toBe(true)
  })

  it.each([
    ['the person', { text: 'continue' }],
    ['new work from the Conductor', { text: 'Now fix the footer too.', via: 'conductor' }]
  ])('%s does', async (_n, msg) => {
    const n = await stopsAt((i) => {
      if (i === 5) keeper.onEvent('wk', { kind: 'user', ...msg })
    })
    expect(n).toBe(12)
  })
})
