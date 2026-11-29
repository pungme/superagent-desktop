import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import {
  addWatch,
  cancelWatch,
  createWatcher,
  describeWatches,
  listWatches,
  type WatchAgent,
  type WatchDeps
} from './conductor-watches'
import { HEARTBEAT_AFTER_MS } from '../shared/conductor-watch'

/** The watcher with a fake load, a fake clock and a recording `send`: what wakes Main, and how often. */
let db: Database.Database
let now: number
let load: number
let agents: WatchAgent[]
let generating: Set<string>
let typing: boolean
let promises: string[]
let sent: { chatId: string; text: string }[]

const WS = 'ws1'
const MAIN = 'main-chat'

function make(over: Partial<WatchDeps> = {}): ReturnType<typeof createWatcher> {
  return createWatcher({
    db: () => db,
    now: () => now,
    load: () => load,
    conductors: () => [{ workspaceId: WS, chatId: MAIN }],
    agents: () => agents,
    isGenerating: (id) => generating.has(id),
    typing: () => typing,
    promises: () => promises,
    send: async (chatId, text) => {
      sent.push({ chatId, text })
      return { ok: true }
    },
    changed: () => undefined,
    ...over
  })
}

beforeEach(() => {
  db = new Database(':memory:')
  now = new Date(2026, 10, 29, 20, 0).getTime()
  load = 45
  agents = []
  generating = new Set()
  typing = false
  promises = []
  sent = []
})

describe('watches in the store', () => {
  it('add, list for the state block, cancel by its words', () => {
    addWatch(db, WS, { kind: 'load-below', n: 30 }, 'send #135 on', { now })
    addWatch(db, WS, { kind: 'idle', ticket: 136, minutes: 10 }, 'check its report', {
      now: now + 1
    })
    // The same condition again replaces it.
    addWatch(db, WS, { kind: 'load-below', n: 30 }, 'send #135 and #138 on', { now: now + 2 })
    const list = listWatches(db, WS)
    expect(list.map((w) => w.then)).toEqual(['check its report', 'send #135 and #138 on'])
    expect(describeWatches(list)).toContain('⏱ load < 30 → send #135 and #138 on')
    expect(cancelWatch(db, WS, 'load < 30')?.then).toBe('send #135 and #138 on')
    expect(listWatches(db, WS)).toHaveLength(1)
    expect(cancelWatch(db, WS, 'load < 30')).toBeNull()
  })
})

describe('the watcher', () => {
  it('a "load < 30" watch wakes Main once when the load drops, then is gone', async () => {
    addWatch(db, WS, { kind: 'load-below', n: 30 }, 'send the four agents on', { now })
    const w = make()
    await w.tick()
    expect(sent).toEqual([])
    load = 13
    await w.tick()
    await w.tick()
    expect(sent).toHaveLength(1)
    expect(sent[0].chatId).toBe(MAIN)
    expect(sent[0].text).toMatch(/^\[Superagent\] Watch "load < 30" fired: the load is 13\.0/)
    expect(listWatches(db, WS)).toEqual([])
  })

  it('waits while Main is mid-turn or the person is typing, then fires', async () => {
    addWatch(db, WS, { kind: 'load-below', n: 30 }, 'go', { now })
    load = 10
    const w = make()
    generating.add(MAIN)
    await w.tick()
    generating.delete(MAIN)
    typing = true
    await w.tick()
    expect(sent).toEqual([])
    expect(listWatches(db, WS)).toHaveLength(1)
    typing = false
    await w.tick()
    expect(sent).toHaveLength(1)
  })

  it('an idle watch uses the turn-end time it saw', async () => {
    agents = [
      { chatId: 'a1', title: 'Icons', ticket: 138, working: false, idleSince: null, state: 'idle' }
    ]
    addWatch(db, WS, { kind: 'idle', ticket: 138, minutes: 5 }, 'look at its report', { now })
    const w = make()
    await w.tick() // learns which chats belong to Main
    w.onEvent('a1', 'turn_end')
    now += 4 * 60_000
    await w.tick()
    expect(sent.filter((s) => s.text.includes('Watch'))).toEqual([])
    now += 60_000
    await w.tick()
    expect(sent.filter((s) => s.text.includes('Watch "#138 idle 5 min"'))).toHaveLength(1)
  })

  it('one heartbeat after 10 quiet minutes, none again until something changes', async () => {
    agents = [
      {
        chatId: 'a1',
        title: 'Progress',
        ticket: 135,
        working: false,
        idleSince: now,
        state: 'waiting',
        stateWhy: 'CI'
      }
    ]
    const w = make()
    await w.tick()
    w.onEvent('a1', 'turn_end')
    expect(sent).toEqual([])
    now += HEARTBEAT_AFTER_MS
    await w.tick()
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toMatch(/^\[Superagent\] heartbeat:/)
    expect(sent[0].text).toContain('#135 "Progress" waits on CI')
    for (let i = 0; i < 5; i++) {
      now += HEARTBEAT_AFTER_MS
      load = 20 + i
      await w.tick()
    }
    expect(sent).toHaveLength(1)
    // A new waiting agent is a change: one more.
    agents = [
      ...agents,
      {
        chatId: 'a2',
        title: 'Icons',
        ticket: 138,
        working: false,
        idleSince: now,
        state: 'waiting',
        stateWhy: 'review'
      }
    ]
    now += HEARTBEAT_AFTER_MS
    await w.tick()
    expect(sent).toHaveLength(2)
  })

  it('never for a project with no activity since launch (a dormant Conductor)', async () => {
    agents = [
      {
        chatId: 'a1',
        title: 'P',
        ticket: 135,
        working: false,
        idleSince: now,
        state: 'waiting',
        stateWhy: 'CI'
      }
    ]
    promises = ['something old']
    const w = make()
    for (let i = 0; i < 4; i++) {
      await w.tick()
      now += HEARTBEAT_AFTER_MS
    }
    expect(sent).toEqual([])
  })

  it('no heartbeat while an agent turn just ended (activity)', async () => {
    agents = [
      {
        chatId: 'a1',
        title: 'P',
        ticket: 135,
        working: false,
        idleSince: now,
        state: 'waiting',
        stateWhy: 'CI'
      }
    ]
    const w = make()
    await w.tick()
    now += HEARTBEAT_AFTER_MS - 60_000
    w.onEvent('a1', 'turn_end')
    now += 60_000
    await w.tick()
    expect(sent).toEqual([])
  })

  it('agents waiting on the load are sent on one at a time, oldest first, when it drops', async () => {
    const waiter = (id: string, ticket: number): WatchAgent => ({
      chatId: id,
      title: `Agent ${ticket}`,
      ticket,
      working: false,
      idleSince: now,
      state: 'waiting',
      stateWhy: 'CPU'
    })
    agents = [waiter('a1', 135), waiter('a2', 138)]
    const w = make()
    await w.tick()
    expect(w.slot(WS).waiting).toEqual(['a1', 'a2'])
    load = 13
    now += 30_000
    await w.tick()
    const resumes = (): string[] =>
      sent.filter((s) => s.text.includes('The Mac is free now')).map((s) => s.chatId)
    expect(resumes()).toEqual(['a1'])
    // a1 runs: a2 waits even though the load is low.
    generating.add('a1')
    agents = [{ ...agents[0], working: true }, agents[1]]
    now += 30_000
    await w.tick()
    expect(resumes()).toEqual(['a1'])
    // a1's turn ends: a2 goes.
    generating.delete('a1')
    agents = [{ ...agents[0], working: false, state: 'done', stateWhy: undefined }, agents[1]]
    w.onEvent('a1', 'turn_end')
    now += 30_000
    await w.tick()
    expect(resumes()).toEqual(['a1', 'a2'])
    // a1 stops on the load again right away: not sent again within the cool-down.
    agents = [
      { ...agents[0], state: 'waiting', stateWhy: 'CPU' },
      { ...agents[1], working: false, state: 'done' }
    ]
    w.onEvent('a2', 'turn_end')
    now += 30_000
    await w.tick()
    expect(resumes()).toEqual(['a1', 'a2'])
    now += 10 * 60_000
    await w.tick()
    expect(resumes()).toEqual(['a1', 'a2', 'a1'])
  })
})
