import { describe, it, expect, vi, beforeEach } from 'vitest'

// The log talks to SQLite through store.ts, which needs Electron at import
// time. Replace both with an in-memory stand-in so the sequencing, backfill and
// fan-out logic is what gets tested.
const { mem, fakeBus, cleared } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { EventEmitter } = require('events') as typeof import('events')
  return {
    mem: {
      events: new Map<string, { seq: number; kind: string; data: string; ts: number }[]>(),
      items: new Map<string, unknown[]>(),
      owned: new Map<string, boolean>(),
      incognito: new Set<string>()
    },
    fakeBus: new EventEmitter(),
    cleared: [] as ((ids: string[]) => void)[]
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  ipcMain: { handle: () => undefined, on: () => undefined },
  // The log tells any open window when a phone extends a chat it isn't driving.
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('../store', () => ({
  isIncognitoChat: (chatId: string) => mem.incognito.has(chatId),
  appendChatEvent: (chatId: string, kind: string, data: unknown) => {
    const buf = mem.events.get(chatId) ?? []
    const seq = buf.length + 1
    buf.push({ seq, kind, data: JSON.stringify(data), ts: Date.now() })
    mem.events.set(chatId, buf)
    return seq
  },
  listChatEvents: (chatId: string, afterSeq: number, limit: number) =>
    (mem.events.get(chatId) ?? [])
      .filter((e) => e.seq > afterSeq)
      .slice(0, limit)
      .map((e) => ({ chatId, ...e })),
  chatEventCount: (chatId: string) => (mem.events.get(chatId) ?? []).length,
  lastChatEventSeq: (chatId: string) => (mem.events.get(chatId) ?? []).length,
  chatEventTs: (chatId: string, seq: number) =>
    (mem.events.get(chatId) ?? []).find((e) => e.seq === seq)?.ts,
  onChatsCleared: (cb: (ids: string[]) => void) => cleared.push(cb),
  loadChatItems: (chatId: string) => mem.items.get(chatId) ?? [],
  setChatSession: () => undefined,
  appendChatItems: (chatId: string, items: unknown[]) => {
    mem.items.set(chatId, [...(mem.items.get(chatId) ?? []), ...items])
    return Promise.resolve()
  }
}))

vi.mock('../agent', () => ({
  agentBus: fakeBus,
  listSessions: () => [...mem.owned.entries()].map(([id, owned]) => ({ id, owned, chatId: 'c1' }))
}))

import {
  startCompanionLog,
  logBus,
  eventsAfter,
  logDiverged,
  tailStart,
  record,
  isGenerating,
  startsTurnByItself,
  _resetLogForTests
} from './log'

/** What store.clearChat does: the rows go, then whoever listens is told. */
function clearChat(chatId: string): void {
  mem.events.delete(chatId)
  for (const cb of cleared) cb([chatId])
}

describe('companion log', () => {
  beforeEach(() => {
    mem.incognito.clear()
    mem.events.clear()
    mem.items.clear()
    mem.owned.clear()
    _resetLogForTests()
    logBus.removeAllListeners()
    startCompanionLog()
  })

  it('numbers events per chat and fans them out', () => {
    const seen: number[] = []
    logBus.on('event', ({ event }) => seen.push(event.seq))
    record('c1', { kind: 'notice', text: 'a' })
    record('c1', { kind: 'notice', text: 'b' })
    record('c2', { kind: 'notice', text: 'x' })
    expect(seen).toEqual([1, 2, 1])
    expect(eventsAfter('c1', 0).events.map((e) => e.seq)).toEqual([1, 2])
    expect(eventsAfter('c1', 1).events.map((e) => e.seq)).toEqual([2])
    expect(eventsAfter('c1', 2).events).toEqual([])
  })

  // The Conductor's cleanup line went straight to the database (appendChatEvent), not through
  // record: the memory skipped its number, and every catch-up served from memory had a gap the
  // phone asked about again and got again. Its chat froze on the iPhone (2026-11-30).
  it('never serves a hole from memory: a line written straight to the store is sent too', async () => {
    const { appendChatEvent } = await import('../store')
    record('cm', { kind: 'user', id: 'u1', text: 'status?', from: 'ios' })
    record('cm', { kind: 'assistant', id: 'a1', text: 'working' })
    appendChatEvent('cm', 'assistant', {
      kind: 'assistant',
      id: 'c1',
      text: 'Cleaned up 6 folders.'
    })
    record('cm', { kind: 'assistant', id: 'a2', text: 'All six agents are working.' })
    expect(eventsAfter('cm', 0).events.map((e) => e.seq)).toEqual([1, 2, 3, 4])
    expect(eventsAfter('cm', 2).events.map((e) => e.seq)).toEqual([3, 4])
    // Newest line not in memory: the phone that holds everything else still gets it.
    appendChatEvent('cm', 'assistant', { kind: 'assistant', id: 'c2', text: 'Kept 1.' })
    expect(eventsAfter('cm', 4).events.map((e) => e.seq)).toEqual([5])
  })

  it('backfills a legacy transcript the first time a chat is touched', () => {
    mem.items.set('old', [
      { kind: 'msg', msg: { id: 'u', role: 'user', text: 'hi' } },
      { kind: 'msg', msg: { id: 'a', role: 'assistant', text: 'hello' } }
    ])
    const { events } = eventsAfter('old', 0)
    expect(events.map((e) => e.data.kind)).toEqual(['user', 'assistant'])
    // A second look does not backfill twice.
    expect(eventsAfter('old', 0).events).toHaveLength(2)
  })

  it('projects agent stream events and mirrors unowned turns into chats.data', () => {
    mem.owned.set('s1', false)
    const deltas: string[] = []
    logBus.on('delta', ({ text }) => deltas.push(text))
    fakeBus.emit('started', { id: 's1', chatId: 'c1' })
    fakeBus.emit('event', {
      id: 's1',
      chatId: 'c1',
      event: {
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } }
      }
    })
    fakeBus.emit('event', {
      id: 's1',
      chatId: 'c1',
      event: {
        type: 'assistant',
        message: { id: 'm', content: [{ type: 'text', text: 'Hi there' }] }
      }
    })
    expect(deltas).toEqual(['Hi'])
    expect(eventsAfter('c1', 0).events.map((e) => e.data.kind)).toEqual(['assistant'])
    // Unowned session → the desktop transcript got the same message.
    expect(mem.items.get('c1')).toEqual([
      { kind: 'msg', msg: { id: 'm-0', role: 'assistant', text: 'Hi there' } }
    ])
  })

  it('does not touch chats.data for a session a window owns', () => {
    mem.owned.set('s2', true)
    fakeBus.emit('user', { id: 's2', chatId: 'c1', text: 'yo', images: [], from: 'desktop' })
    expect(eventsAfter('c1', 0).events[0].data).toMatchObject({ kind: 'user', text: 'yo' })
    expect(mem.items.get('c1')).toBeUndefined()
  })

  it('keeps the phone-supplied localId as the user event id', () => {
    mem.owned.set('s3', false)
    fakeBus.emit('user', {
      id: 's3',
      chatId: 'c1',
      text: 'from phone',
      images: [],
      from: 'ios',
      localId: 'L1'
    })
    expect(eventsAfter('c1', 0).events[0].data).toMatchObject({ id: 'L1', from: 'ios' })
  })

  it('marks a chat generating on silent resend without recording a second user bubble', () => {
    mem.owned.set('s3', false)
    fakeBus.emit('user', {
      id: 's3',
      chatId: 'c1',
      text: 'Cloud env? For what?',
      images: [],
      from: 'ios',
      localId: 'L1'
    })
    fakeBus.emit('held', { chatId: 'c1', workspaceId: 'w1' })
    expect(isGenerating('c1')).toBe(false)
    fakeBus.emit('resend', { id: 's4', chatId: 'c1', workspaceId: 'w1' })
    expect(isGenerating('c1')).toBe(true)
    const userEvents = eventsAfter('c1', 0).events.filter((e) => e.data.kind === 'user')
    expect(userEvents).toHaveLength(1)
  })

  it('tells phones when a chat is cleared, and serves the new log from 1', () => {
    const resets: string[] = []
    logBus.on('reset', ({ chatId }) => resets.push(chatId))
    for (const text of ['a', 'b', 'c']) record('c1', { kind: 'notice', text })
    clearChat('c1')
    expect(resets).toEqual(['c1'])
    // Nothing of the old conversation is served from memory.
    expect(eventsAfter('c1', 0).events).toEqual([])
    record('c1', { kind: 'notice', text: 'fresh' })
    expect(eventsAfter('c1', 0).events.map((e) => [e.seq, e.data])).toEqual([
      [1, { kind: 'notice', text: 'fresh' }]
    ])
  })

  it('spots a phone still holding the log from before a clear', () => {
    for (const text of ['a', 'b', 'c']) record('c1', { kind: 'notice', text })
    const oldTs = mem.events.get('c1')![2].ts
    // Caught up, or behind: the same log.
    expect(logDiverged('c1', 0)).toBe(false)
    expect(logDiverged('c1', 3)).toBe(false)
    expect(logDiverged('c1', 3, oldTs)).toBe(false)
    expect(logDiverged('c1', 3, oldTs + 900)).toBe(false)

    clearChat('c1')
    record('c1', { kind: 'notice', text: 'fresh' })
    // Ahead of the Mac: it can only be the old conversation.
    expect(logDiverged('c1', 3)).toBe(true)
    // The new log has grown past where the phone was; the time gives it away.
    record('c1', { kind: 'notice', text: 'two' })
    record('c1', { kind: 'notice', text: 'three' })
    mem.events.get('c1')![2].ts = oldTs + 60_000
    expect(logDiverged('c1', 3, oldTs)).toBe(true)
    expect(logDiverged('c1', 3, oldTs + 60_000)).toBe(false)
    // An older phone sends no time: nothing to go on, so it is left alone.
    expect(logDiverged('c1', 3)).toBe(false)
  })

  it('starts a phone that holds nothing at the tail it asked for', () => {
    for (let i = 1; i <= 10; i++) record('c1', { kind: 'notice', text: String(i) })
    expect(tailStart('c1', 4)).toBe(6)
    expect(eventsAfter('c1', tailStart('c1', 4)).events.map((e) => e.seq)).toEqual([7, 8, 9, 10])
    // Shorter than the tail: all of it.
    expect(tailStart('c1', 400)).toBe(0)
    expect(tailStart('never-seen', 400)).toBe(0)
  })

  it('publishes idle when the cancelled turn has an idle replacement', () => {
    const busy = vi.fn()
    logBus.on('busy', busy)
    mem.owned.set('old', true)
    fakeBus.emit('user', { id: 'old', chatId: 'c1', workspaceId: 'w1', text: 'build', images: [], from: 'desktop' })
    mem.owned.set('new', true)
    fakeBus.emit('turn-cancelled', { id: 'old', chatId: 'c1', workspaceId: 'w1' })
    expect(isGenerating('c1')).toBe(false)
    expect(busy).toHaveBeenCalledTimes(2)
    fakeBus.emit('exit', { id: 'old', chatId: 'c1', deliberate: true })
    expect(isGenerating('c1')).toBe(false)
  })

  it('does not clear a replacement turn when the outgoing session is cancelled', () => {
    fakeBus.emit('user', { id: 'old', chatId: 'c1', text: 'build', images: [], from: 'desktop' })
    mem.owned.set('new', true)
    fakeBus.emit('resend', { id: 'new', chatId: 'c1' })
    fakeBus.emit('turn-cancelled', { id: 'old', chatId: 'c1' })
    fakeBus.emit('exit', { id: 'old', chatId: 'c1', deliberate: true })
    expect(isGenerating('c1')).toBe(true)
  })

  it('says the agent stopped only when nobody stopped it', () => {
    fakeBus.emit('exit', { id: 's1', chatId: 'c1', deliberate: true })
    expect(eventsAfter('c1', 0).events).toEqual([])
    fakeBus.emit('exit', { id: 's2', chatId: 'c1', deliberate: false })
    expect(eventsAfter('c1', 0).events.map((e) => e.data.kind)).toEqual(['notice'])
  })
})

describe('a turn that starts by itself (#133, 2026-11-30)', () => {
  beforeEach(() => {
    mem.events.clear()
    mem.owned.clear()
    _resetLogForTests()
    logBus.removeAllListeners()
    startCompanionLog()
  })
  const ev = (event: Record<string, unknown>): void => {
    fakeBus.emit('event', { id: 's1', chatId: 'c1', event })
  }

  it('is working again when its own words arrive after a result with no new prompt', () => {
    fakeBus.emit('user', { id: 's1', chatId: 'c1', text: 'audit', images: [], from: 'desktop' })
    expect(isGenerating('c1')).toBe(true)
    ev({ type: 'result', subtype: 'success' })
    expect(isGenerating('c1')).toBe(false)
    // a finished sub-agent wakes the CLI: a turn with no prompt of ours
    ev({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Task done' }] } })
    expect(isGenerating('c1')).toBe(true)
    ev({ type: 'result', subtype: 'success' })
    expect(isGenerating('c1')).toBe(false)
  })
  it('a child result cannot end the parent turn', () => {
    fakeBus.emit('user', { id: 's1', chatId: 'c1', text: 'audit', images: [], from: 'desktop' })
    ev({ type: 'result', parent_tool_use_id: 'child' })
    expect(isGenerating('c1')).toBe(true)
    ev({ type: 'result' })
    expect(isGenerating('c1')).toBe(false)
  })
  it("a sub-agent's own messages do not start the parent's turn", () => {
    ev({ type: 'assistant', parent_tool_use_id: 'toolu_1', message: { id: 'm2', content: [] } })
    expect(isGenerating('c1')).toBe(false)
    expect(startsTurnByItself({ type: 'system', subtype: 'background_tasks_changed' })).toBe(false)
  })
})

describe('clipForPhone', () => {
  it('an older cut call reaches the phone in plain words; other failures as they are', async () => {
    const { clipForPhone } = await import('./log')
    const ev = (summary: string): Parameters<typeof clipForPhone>[0] => ({
      chatId: 'c',
      seq: 1,
      ts: 1,
      data: { kind: 'tool_result', toolId: 't', ok: false, summary }
    })
    const raw = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing"
    expect(clipForPhone(ev(raw)).data).toMatchObject({ summary: 'It was stopped before it ran.' })
    const other = ev('Exit code 1')
    expect(clipForPhone(other)).toBe(other)
  })

  it('keeps the first part of a huge message and says what it left out', async () => {
    const { clipForPhone } = await import('./log')
    const big = 'x'.repeat(100_000)
    const out = clipForPhone({
      chatId: 'c',
      seq: 1,
      ts: 1,
      data: { kind: 'user', id: 'u', text: big } as never
    })
    const text = (out.data as { text: string }).text
    expect(text.startsWith('x'.repeat(60_000))).toBe(true)
    expect(text.length).toBeLessThan(60_200)
    expect(text).toContain('40,000 more characters')
    const small = {
      chatId: 'c',
      seq: 2,
      ts: 1,
      data: { kind: 'assistant', id: 'a', text: 'hi' } as never
    }
    expect(clipForPhone(small)).toBe(small)
  })
  it('sends an old cleanup line as a housekeeping event the phone skips, keeping its number', async () => {
    const { clipForPhone } = await import('./log')
    const out = clipForPhone({
      chatId: 'main',
      seq: 28833,
      ts: 1,
      data: {
        kind: 'assistant',
        id: 'cleanup-1797923045856-ie8s3l',
        text: 'Freed the folder of 1 finished agent. Its chat stays; a new message gives it a fresh folder from main.'
      } as never
    })
    expect(out.seq).toBe(28833)
    expect(out.data).toEqual({ kind: 'housekeeping' })
  })
  it('keeps nothing of an incognito chat and tells nobody', () => {
    mem.incognito.add('secret')
    const seen: unknown[] = []
    logBus.on('event', (e: unknown) => seen.push(e))
    const ev = record('secret', { kind: 'user', id: 'u1', text: 'private', images: [] } as never)
    expect(ev.seq).toBe(0)
    expect(mem.events.get('secret')).toBeUndefined()
    expect(eventsAfter('secret', 0).events).toEqual([])
    expect(seen).toEqual([])
    // Another chat is recorded as before.
    expect(record('open', { kind: 'user', id: 'u2', text: 'hi', images: [] } as never).seq).toBe(1)
  })
})
