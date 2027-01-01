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
import { HEARTBEAT_AFTER_MS, newFacts, overlapFacts, withTold } from '../shared/conductor-watch'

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

  it('one heartbeat after 10 quiet minutes, none again for 30 minutes unless something changes', async () => {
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
    for (let i = 0; i < 2; i++) {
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

describe('supervision: long work that goes quiet (2026-12-11, #243)', () => {
  const MIN = 60_000
  const NET = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
  const worker = (over: Partial<WatchAgent> = {}): WatchAgent => ({
    chatId: 'w243',
    title: 'Find-yourself photo email',
    ticket: 243,
    working: false,
    idleSince: now,
    state: 'waiting',
    stateWhy: 'the send (group 2 of 3), watched by a monitor',
    tracked: true,
    ...over
  })
  /** The agent reports every 3 minutes for a while, as the real send did. */
  function reportsEvery3Min(w: ReturnType<typeof createWatcher>, times: number): void {
    for (let i = 0; i < times; i++) {
      now += 3 * MIN
      w.onEvent('w243', 'turn_end', { ok: true })
    }
  }
  const stalled = (): { chatId: string; text: string }[] =>
    sent.filter((s) => s.text.startsWith('[Superagent] stalled:'))

  async function ticksFor(w: ReturnType<typeof createWatcher>, minutes: number): Promise<void> {
    for (let i = 0; i < minutes * 2; i++) {
      now += 30_000
      await w.tick()
    }
  }

  it('Main hears about it 12 minutes after its last report, then at 24 and 48, not before', async () => {
    agents = [worker()]
    const w = make()
    await w.tick()
    reportsEvery3Min(w, 6)
    await ticksFor(w, 11)
    expect(stalled()).toHaveLength(0)
    await ticksFor(w, 2)
    expect(stalled()).toHaveLength(1)
    expect(stalled()[0].chatId).toBe(MAIN)
    expect(stalled()[0].text).toContain('#243 "Find-yourself photo email": silent for 12 min')
    expect(stalled()[0].text).toContain('normally reports about every 3 min')
    await ticksFor(w, 12)
    expect(stalled()).toHaveLength(2)
    await ticksFor(w, 24)
    expect(stalled()).toHaveLength(3)
  })

  it('a report from the agent starts the count again', async () => {
    agents = [worker()]
    const w = make()
    await w.tick()
    reportsEvery3Min(w, 6)
    await ticksFor(w, 13)
    expect(stalled()).toHaveLength(1)
    w.onEvent('w243', 'turn_end', { ok: true })
    await ticksFor(w, 9)
    expect(stalled()).toHaveLength(1)
  })

  it('a network outage is said so, and Main is told again when its own turn could not go', async () => {
    agents = [worker()]
    let up = false
    const w = make({
      send: async (chatId, text) => {
        if (!up && text.startsWith('[Superagent] stalled:')) return { ok: false }
        sent.push({ chatId, text })
        return { ok: true }
      }
    })
    await w.tick()
    reportsEvery3Min(w, 6)
    w.onEvent('w243', 'assistant', { text: NET })
    w.onEvent('w243', 'turn_end', { ok: true })
    await ticksFor(w, 14)
    expect(stalled()).toHaveLength(0)
    up = true
    await ticksFor(w, 1)
    expect(stalled()).toHaveLength(1)
    expect(stalled()[0].text).toContain('could not reach the network')
    expect(stalled()[0].text).toContain('retrying it every few minutes')
  })

  it.each([
    ['working', { working: true }],
    ['asking the person', { needsPerson: true }],
    ['stopped by the person', { stopped: true }],
    ['done', { state: 'done' }],
    ['no promise or wait about it', { tracked: false }],
    ['waiting on CI', { stateWhy: 'CI' }]
  ])('never chases an agent that is %s', async (_n, over) => {
    agents = [worker(over as Partial<WatchAgent>)]
    const w = make()
    await w.tick()
    reportsEvery3Min(w, 6)
    await ticksFor(w, 90)
    expect(stalled()).toHaveLength(0)
  })

  it('waits while Main is mid-turn or the person types, then says it', async () => {
    agents = [worker()]
    const w = make()
    await w.tick()
    reportsEvery3Min(w, 6)
    typing = true
    await ticksFor(w, 14)
    expect(stalled()).toHaveLength(0)
    typing = false
    await ticksFor(w, 1)
    expect(stalled()).toHaveLength(1)
  })

  it('several quiet agents are one message', async () => {
    agents = [worker(), worker({ chatId: 'w300', ticket: 300, title: 'Other send' })]
    const w = make()
    await w.tick()
    reportsEvery3Min(w, 6)
    w.onEvent('w300', 'turn_end', { ok: true })
    now += 20 * MIN
    await w.tick()
    expect(stalled()).toHaveLength(1)
    expect(stalled()[0].text).toContain('2 pieces of work')
  })

  it('a sleeping Mac catches up on wake: agents get 90 s to report, then Main is told', async () => {
    agents = [worker()]
    const w = make({ wakeGapMs: 3 * MIN })
    await w.tick()
    reportsEvery3Min(w, 6)
    await w.tick()
    // The Mac sleeps for 6 hours: no tick runs.
    now += 6 * 3_600_000
    await w.catchUp()
    expect(stalled()).toHaveLength(0)
    await ticksFor(w, 2)
    expect(stalled()).toHaveLength(1)
  })

  it('a long gap between ticks is read as a sleep even without the power event', async () => {
    agents = [worker()]
    const w = make({ wakeGapMs: 3 * MIN })
    await w.tick()
    reportsEvery3Min(w, 6)
    await w.tick()
    now += 5 * 3_600_000
    await w.tick()
    expect(stalled()).toHaveLength(0)
    await ticksFor(w, 2)
    expect(stalled()).toHaveLength(1)
  })
})

describe('an identical heartbeat never wakes Main again (token audit 2026-12-18, item 2)', () => {
  const waiter = (why: string): WatchAgent => ({
    chatId: 'a1',
    title: 'Send',
    ticket: 243,
    working: false,
    idleSince: now,
    state: 'waiting',
    stateWhy: why,
    tracked: false
  })
  const beats = (): number => sent.filter((s) => s.text.startsWith('[Superagent] heartbeat')).length

  it('one heartbeat for a list, none for 12 h of the same list, one again after a change', async () => {
    agents = [waiter('background task')]
    promises = ['Report when the send is done']
    const w = make()
    await w.tick()
    w.onEvent('a1', 'turn_end')
    for (let i = 0; i < 12 * 60 * 2; i++) {
      now += 30_000
      await w.tick()
    }
    expect(beats()).toBe(1)
    expect(sent.find((s) => s.text.includes('Nothing changed in this list'))).toBeUndefined()
    // A change (the wait is another one now) after new activity: the first heartbeat after it goes.
    agents = [waiter('CI run 123')]
    w.onEvent('a1', 'turn_end')
    now += HEARTBEAT_AFTER_MS
    await w.tick()
    expect(beats()).toBe(2)
  })

  it('a countdown in the wait is not a change', async () => {
    agents = [waiter('the retry (wakes in ~29 min)')]
    const w = make()
    await w.tick()
    w.onEvent('a1', 'turn_end')
    now += HEARTBEAT_AFTER_MS
    await w.tick()
    expect(beats()).toBe(1)
    agents = [waiter('the retry (wakes in ~19 min)')]
    w.onEvent('a1', 'turn_end')
    now += HEARTBEAT_AFTER_MS
    await w.tick()
    expect(beats()).toBe(1)
  })

  it('remembers the last list across a sleep and an app restart', async () => {
    agents = [waiter('background task')]
    const w = make({ wakeGapMs: 3 * 60_000 })
    await w.tick()
    w.onEvent('a1', 'turn_end')
    now += HEARTBEAT_AFTER_MS
    await w.tick()
    expect(beats()).toBe(1)
    // The Mac slept an hour (or a tick ran long): the same list stays quiet.
    w.onEvent('a1', 'turn_end')
    now += 60 * 60_000
    await w.tick()
    now += HEARTBEAT_AFTER_MS
    await w.tick()
    expect(beats()).toBe(1)
    // A new watcher on the same store (the app restarted): still nothing new.
    const w2 = make()
    await w2.tick()
    w2.onEvent('a1', 'turn_end')
    now += HEARTBEAT_AFTER_MS
    await w2.tick()
    expect(beats()).toBe(1)
  })

  it('a heartbeat that did not reach Main is tried again', async () => {
    agents = [waiter('background task')]
    let fail = true
    const w = make({
      send: async (chatId, text) => {
        if (fail) return { ok: false }
        sent.push({ chatId, text })
        return { ok: true }
      }
    })
    await w.tick()
    w.onEvent('a1', 'turn_end')
    now += HEARTBEAT_AFTER_MS
    await w.tick()
    expect(beats()).toBe(0)
    fail = false
    now += HEARTBEAT_AFTER_MS
    await w.tick()
    expect(beats()).toBe(1)
  })
})

describe('PR auto-fix watch', () => {
  const base = { number: 7, state: 'open', isDraft: false, isFork: false, headRef: 'fix', baseRef: 'main', pr: 7 } as const
  const failing = (head: string, tail = 'boom'): import('../shared/pr-autofix').PrFacts => ({
    ...base, head, checks: 'fail', failed: [{ name: 'build', link: '', runId: '1' }], logTail: tail
  })
  const arm = (): void => {
    addWatch(db, WS, { kind: 'pr-needs-fix', cwd: '/r', pr: 7, rounds: 0, handled: [], startedAt: now }, 'spawn a fixer', { now })
  }

  it('wakes Main once per failing sha with the brief, counts rounds, stops at 3', async () => {
    let facts = failing('a1')
    const w = make({ pr: async () => facts, prLog: async () => 'Error: x' })
    arm()
    await w.tick()
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toMatch(/^\[Superagent\] Watch "PR #7" fired: CI failed on fix/)
    expect(sent[0].text).toContain('git push origin HEAD:fix')
    await w.tick()
    expect(sent).toHaveLength(1) // same sha: the fixer is working
    for (const [i, sha] of ['b2', 'c3'].entries()) {
      facts = failing(sha, `different ${i}`)
      await w.tick()
    }
    expect(sent).toHaveLength(3)
    facts = failing('d4', 'yet another')
    await w.tick()
    expect(sent).toHaveLength(4)
    expect(sent[3].text).toMatch(/auto-fix stops: 3 fix rounds/)
    expect(listWatches(db, WS)).toEqual([])
  })

  it('green and merged close it; a draft never fixes; gh failing just waits', async () => {
    let facts: import('../shared/pr-autofix').PrFacts | null = null
    const w = make({ pr: async () => facts })
    arm()
    await w.tick()
    expect(sent).toHaveLength(0)
    expect(listWatches(db, WS)).toHaveLength(1)
    facts = { ...failing('a'), isDraft: true }
    await w.tick()
    expect(sent[0].text).toMatch(/draft/)
    expect(listWatches(db, WS)).toEqual([])
    arm()
    facts = { ...failing('a'), checks: 'pass', failed: [] }
    await w.tick()
    expect(sent[1].text).toMatch(/is green/)
    expect(sent[1].text).toMatch(/do not merge/)
    arm()
    facts = { ...failing('a'), state: 'merged' }
    await w.tick()
    expect(sent[2].text).toMatch(/merged/)
    expect(listWatches(db, WS)).toEqual([])
  })

  it('waits while Main is busy', async () => {
    const w = make({ pr: async () => failing('a') })
    arm()
    generating.add(MAIN)
    await w.tick()
    expect(sent).toHaveLength(0)
    generating.clear()
    await w.tick()
    expect(sent).toHaveLength(1)
  })
})


it('retries a newly satisfied watch after a failed delivery, including after restart', async () => {
  addWatch(db, WS, { kind: 'load-below', n: 30 }, 'send the waiting work on', { now })
  load = 10
  await make({ send: async () => ({ ok: false }) }).tick()
  expect(listWatches(db, WS)).toHaveLength(1)
  await make().tick()
  expect(sent.filter((s) => s.text.includes('fired:'))).toHaveLength(1)
  expect(listWatches(db, WS)).toHaveLength(0)
})

describe('a quiet agent is told again only when there is something new', () => {
  const H = 3600_000
  const quiet = (why: string, over: Partial<WatchAgent> = {}): WatchAgent => ({
    chatId: 'a1', title: 'Store release', ticket: 7, working: false, idleSince: now, state: 'waiting', stateWhy: why, tracked: true, ...over
  })
  /** Every half hour for so long, the way the clock drives it, from a fresh start of the app. */
  const over = async (hours: number): Promise<number> => {
    const from = sent.length
    const w = make()
    for (let t = 0; t < hours * 2; t++) {
      now += H / 2
      await w.tick()
    }
    return sent.slice(from).filter((x) => /stalled:/.test(x.text)).length
  }
  it.each(["Apple's review of build 177", "personaction: the person's go to merge it", 'time: 2026-11-30 14:00, then look again'])(
    'an outside wait, once: %s',
    async (why) => {
      agents = [quiet(why)]
      expect(await over(5)).toBe(1)
      expect(await over(5)).toBe(1) // the slow check, after six hours
    }
  )
  it('also across restarts', async () => {
    agents = [quiet("Apple's review of build 177")]
    expect([await over(2), await over(2), await over(1)]).toEqual([1, 0, 0])
  })
  it.each([
    'iPhone simulator (held by #107)',
    'the independent review of ce67d89f',
    "personaction: the person's go; agent: 34 to take its copy down",
    'time: 2026-11-30 14:00 close-out of the hourly check'
  ])('what the Conductor can move is told as often as before: %s', async (why) => {
    agents = [quiet(why)]
    expect(await over(5)).toBeGreaterThan(2)
  })
  it('an agent that stopped or failed is told as often as before', async () => {
    agents = [quiet('not finished', { state: 'idle' })]
    expect(await over(5)).toBeGreaterThan(2)
    const w = make()
    agents = [quiet("Apple's review of build 177")]
    await w.tick()
    sent = []
    for (let n = 0; n < 2; n++) {
      w.onEvent('a1', 'assistant', { text: 'It broke.' })
      w.onEvent('a1', 'turn_end', { ok: false })
      now += H
      await w.tick()
    }
    expect(sent.filter((x) => /stalled:/.test(x.text))).toHaveLength(2)
  })
  it('another wait, or the hour it named, is told at once', async () => {
    agents = [quiet('time: 2026-11-29 23:00, then look at the order')]
    expect(await over(2)).toBe(1)
    expect(await over(2)).toBeGreaterThan(0) // 23:00 came
    agents = [quiet("Apple's review of build 178")]
    expect(await over(1)).toBe(1)
  })
  it('a notice that did not reach Main is sent again', async () => {
    agents = [quiet("Apple's review of build 177")]
    let up = false
    const w = make({ send: async (chatId, text) => (up && sent.push({ chatId, text }), { ok: up }) })
    now += H
    await w.tick()
    up = true
    now += H
    await w.tick()
    expect(sent.filter((x) => /stalled:/.test(x.text))).toHaveLength(1)
  })
})

describe('agents that changed the same files', () => {
  const at = 1_000_000
  const first = overlapFacts(['A', 'B', 'C'], ['x.ts', 'y.ts'], ['c1', 'c2'])
  const told = withTold(first, {}, at)
  it('nothing new: one of them closed, another order, a finish without commits', () => {
    expect(newFacts(overlapFacts(['B', 'A'], ['y.ts'], ['c2', 'c1']), told, at + 1)).toEqual([])
  })
  it.each([
    ['agent', overlapFacts(['A', 'B', 'D'], ['x.ts'], ['c1'])],
    ['file', overlapFacts(['A', 'B'], ['x.ts', 'z.ts'], ['c1'])],
    ['commit', overlapFacts(['A', 'B'], ['x.ts'], ['c1', 'c3'])]
  ])('a new %s is told', (_n, facts) => {
    expect(newFacts(facts, told, at + 1)).toHaveLength(1)
  })
})

it('a repeating watch cancelled while its message goes out stays cancelled', async () => {
  addWatch(db, WS, { kind: 'load-below', n: 30 }, 'RRR', { now, repeat: true } as never)
  load = 10
  const w = make({
    send: async (chatId, text) => {
      sent.push({ chatId, text })
      cancelWatch(db, WS, 'load < 30')
      return { ok: true }
    }
  })
  await w.tick()
  expect(sent.length).toBeGreaterThan(0)
  expect(listWatches(db, WS)).toHaveLength(0)
})

it('two agents without a number and with the same title are told apart', async () => {
  const one = (chatId: string): WatchAgent => ({ chatId, title: 'New chat', ticket: null, working: false, idleSince: now, state: 'waiting', stateWhy: "personaction: the person's go to merge it", tracked: true })
  agents = [one('a1')]
  const w = make()
  now += 3600_000
  await w.tick()
  const before = sent.length
  expect(before).toBeGreaterThan(0)
  agents = [one('a1'), one('a2')]
  now += 3600_000
  await w.tick()
  now += 3600_000
  await w.tick()
  expect(sent.length).toBeGreaterThan(before)
})
