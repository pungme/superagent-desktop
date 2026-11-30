import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import {
  addWatch,
  closedPromises,
  createWatcher,
  listWatches,
  recordClosedPromise,
  retireWatchesFor,
  type WatchAgent
} from './conductor-watches'
import {
  promiseOf,
  promiseReminderDue,
  promiseSuperseded,
  staleWatch
} from '../shared/conductor-watch'

/**
 * Stale reminders, replayed from 2026-11-30 (the real words of the Conductor's promise and
 * watches in the superagent project): the promise about TestFlight 229 was closed at 11:21, and
 * two watches set for it still fired afterwards, waking Main to answer "out of date".
 */
const PROMISE_229 = {
  key: 'promise: TestFlight build 229 with all iOS fixes (#168-#173): sequence the simulator, then tell #146 to upload; send the user the build number',
  what: 'TestFlight build 229 with all iOS fixes (#168-#173): sequence the simulator, then tell #146 to upload; send the user the build number',
  waitingOn: '#146',
  doneWhen: 'build 229 is processed in TestFlight and the user has the build number'
}
const PROMISE_SIMS = {
  key: 'promise: After the iOS fixes and TestFlight 229 finish: shut down all simulators',
  what: 'After the iOS fixes and TestFlight 229 finish: shut down all simulators and delete the unneeded ones (25 now), keeping one iPhone 17, one iPad Pro, one iPhone Duo',
  waitingOn: '#146, #171, #173',
  doneWhen: 'only the three pool simulators are left'
}
const WATCH_146 =
  'Read #146: if 229 is processed in TestFlight, report it + contents and close the 229 promise; else nudge it to check ASC processing.'
const WATCH_ALL =
  "Check iOS main for #168 #171 #172 #173; if all there, tell #146 to build+upload TestFlight 229 (targeted, no suite); else report what's missing."

const WS = 'ws1'
const MAIN = 'main'
let db: Database.Database
let now: number
let agents: WatchAgent[]
let open: (typeof PROMISE_229)[]
let sent: string[]
const agent = (ticket: number, over: Partial<WatchAgent> = {}): WatchAgent => ({
  chatId: `c${ticket}`,
  title: `#${ticket}`,
  ticket,
  working: false,
  idleSince: now - 60 * 60_000,
  state: 'done',
  ...over
})

beforeEach(() => {
  db = new Database(':memory:')
  now = new Date(2026, 10, 30, 11, 21).getTime()
  agents = [146, 168, 171, 172, 173].map((t) => agent(t))
  open = [PROMISE_SIMS]
  sent = []
})

const watcher = () =>
  createWatcher({
    db: () => db,
    now: () => now,
    load: () => 5,
    conductors: () => [{ workspaceId: WS, chatId: MAIN }],
    agents: () => agents,
    isGenerating: () => false,
    typing: () => false,
    promises: () => open.map((p) => p.what),
    openPromises: () => open,
    closePromise: (_ws, key) => {
      const p = open.find((x) => x.key === key)
      open = open.filter((x) => x.key !== key)
      if (p) recordClosedPromise(db, WS, p, now)
    },
    send: async (_c, text) => {
      sent.push(text)
      return { ok: true }
    },
    changed: () => undefined
  })

describe('the 229 reminders of 2026-11-30', () => {
  it('link to the promise they were for, not to the open one that also says 229', () => {
    const refs = [
      { ...PROMISE_229, open: false },
      { ...PROMISE_SIMS, open: true }
    ]
    expect(promiseOf(WATCH_146, refs)?.key).toBe(PROMISE_229.key)
    expect(promiseOf(WATCH_ALL, refs)?.key).toBe(PROMISE_229.key)
    expect(promiseOf('Shut down the simulators once #171 and #173 are done', refs)?.key).toBe(
      PROMISE_SIMS.key
    )
  })

  it('retire silently once that promise is closed: Main is not woken', async () => {
    addWatch(db, WS, { kind: 'idle', ticket: 146, minutes: 10 }, WATCH_146, {
      now: now - 10 * 60_000
    })
    addWatch(db, WS, { kind: 'all-idle', tickets: [168, 171, 172, 173] }, WATCH_ALL, {
      now: now - 5 * 60_000
    })
    // Main closes the promise (conductor_close_promise records it and retires what was for it).
    recordClosedPromise(db, WS, PROMISE_229, now)
    const gone = retireWatchesFor(
      db,
      WS,
      open.map((p) => ({ ...p, open: true })),
      now
    )
    expect(gone.map((w) => w.then)).toEqual([WATCH_146, WATCH_ALL])
    now += 20 * 60_000
    await watcher().tick()
    expect(sent).toEqual([])
  })

  it('a watch set after the close is retired at the next tick instead of firing', async () => {
    recordClosedPromise(db, WS, PROMISE_229, now)
    now += 10 * 60_000
    addWatch(db, WS, { kind: 'all-idle', tickets: [168, 171, 172, 173] }, WATCH_ALL, { now })
    await watcher().tick()
    expect(sent).toEqual([])
    expect(listWatches(db, WS)).toEqual([])
  })

  it('a watch for the open promise still fires', async () => {
    recordClosedPromise(db, WS, PROMISE_229, now)
    addWatch(
      db,
      WS,
      { kind: 'all-idle', tickets: [171, 173] },
      'Shut down all simulators and delete the unneeded ones, keeping one iPhone 17, one iPad Pro, one iPhone Duo',
      { now }
    )
    await watcher().tick()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatch(/^\[Superagent\] Watch "#171, #173 idle or done" fired/)
  })
})

describe('superseded reminders', () => {
  it('a watch whose agents are all closed goes silently', async () => {
    addWatch(db, WS, { kind: 'idle', ticket: 146, minutes: 5 }, 'report the build number', { now })
    agents = agents.filter((a) => a.ticket !== 146) // closed: not in the open list
    now += 10 * 60_000
    await watcher().tick()
    expect(sent).toEqual([])
    expect(listWatches(db, WS)).toEqual([])
  })

  it('"#146 idle 10 min" replaces "#146 idle 5 min"', () => {
    addWatch(db, WS, { kind: 'idle', ticket: 146, minutes: 5 }, 'report 229', { now })
    addWatch(db, WS, { kind: 'idle', ticket: 146, minutes: 10 }, 'report 229 if processed', { now })
    expect(listWatches(db, WS).map((w) => w.id)).toEqual(['watch: #146 idle 10 min'])
  })

  it('a promise waiting only on closed agents is closed quietly (kept on record)', async () => {
    open = [{ ...PROMISE_229 }]
    agents = agents.filter((a) => a.ticket !== 146)
    await watcher().tick()
    expect(open).toEqual([])
    expect(closedPromises(db, WS, now).map((p) => p.key)).toEqual([PROMISE_229.key])
    expect(sent).toEqual([])
  })

  it('but not one that names more than its agents', () => {
    expect(promiseSuperseded('#104, #107 merges', () => undefined)).toBe(false)
    expect(promiseSuperseded('both agents', () => undefined)).toBe(false)
    expect(promiseSuperseded('#104, #107', () => undefined)).toBe(true)
  })

  it('staleWatch says why', () => {
    const w = {
      id: 'x',
      cond: { kind: 'idle' as const, ticket: 146, minutes: 5 },
      then: WATCH_146,
      createdAt: now
    }
    expect(staleWatch(w, { agent: () => undefined, promises: [] })).toBe('#146 is closed')
    expect(
      staleWatch(w, {
        agent: () => ({ working: false, idleSince: now }),
        promises: [{ ...PROMISE_229, open: false }]
      })
    ).toMatch(/^its promise "TestFlight build 229/)
  })
})

describe('promise reminders after a turn', () => {
  it('only when the turn says where it stands, once per state', () => {
    const key = PROMISE_229.key
    // Mid-work turns (the 20 reminders of 2026-11-30): none.
    expect(promiseReminderDue({ state: 'idle', why: 'not finished' }, key, undefined).due).toBe(
      false
    )
    expect(promiseReminderDue({ state: 'waiting', why: 'tests' }, key, undefined).due).toBe(false)
    const first = promiseReminderDue(
      { state: 'done', why: 'status line: DONE', marked: true },
      key,
      undefined
    )
    expect(first.due).toBe(true)
    expect(
      promiseReminderDue({ state: 'done', why: 'status line: DONE', marked: true }, key, first.sig)
        .due
    ).toBe(false)
    expect(
      promiseReminderDue({ state: 'needs-you', why: 'asks you to choose' }, key, first.sig).due
    ).toBe(true)
  })
})
