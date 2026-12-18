import { describe, it, expect } from 'vitest'
import {
  checkWatches,
  describeCond,
  evaluate,
  heartbeatDecision,
  steadyWhy,
  HEARTBEAT_AFTER_MS,
  parseTime,
  stepSlotQueue,
  waitsOnLoad,
  watchMessage,
  WATCH_MAX_AGE_MS,
  type AgentFacts,
  type SlotQueue,
  type Watch,
  type WatchCond,
  type WatchFacts
} from './conductor-watch'
import { describeNotice } from './system-notice'

const T0 = new Date(2026, 10, 29, 20, 0, 0).getTime()
const facts = (
  over: Partial<WatchFacts> & { agents?: Record<number, AgentFacts> } = {}
): WatchFacts => ({
  now: over.now ?? T0,
  load1: over.load1 ?? 45,
  agent: over.agent ?? ((t) => over.agents?.[t])
})
const watch = (over: Partial<Watch>): Watch => ({
  id: 'w',
  cond: { kind: 'load-below', n: 30 },
  then: 'send the four agents on',
  createdAt: T0,
  ...over
})

describe('evaluate', () => {
  it('load below N, from the 1-minute load', () => {
    expect(evaluate({ kind: 'load-below', n: 30 }, facts({ load1: 45 }))).toBe(false)
    expect(evaluate({ kind: 'load-below', n: 30 }, facts({ load1: 13 }))).toBe(true)
    expect(evaluate({ kind: 'load-below', n: 30 }, facts({ load1: NaN }))).toBe(false)
  })

  it('agent idle for M minutes, never while it works, never for an unknown agent', () => {
    const c = { kind: 'idle', ticket: 135, minutes: 10 } as const
    const idle = (min: number, working = false): WatchFacts =>
      facts({ agents: { 135: { working, idleSince: T0 - min * 60_000 } } })
    expect(evaluate(c, idle(9))).toBe(false)
    expect(evaluate(c, idle(10))).toBe(true)
    expect(evaluate(c, idle(30, true))).toBe(false)
    expect(evaluate(c, facts())).toBe(false)
  })

  it("an agent's commits on main: a branch with nothing unmerged", () => {
    const c = { kind: 'on-main', ticket: 136 } as const
    const a = (unmerged: number | undefined, branch = 'feature-x'): WatchFacts =>
      facts({ agents: { 136: { working: false, idleSince: T0, unmerged, branch } } })
    expect(evaluate(c, a(2))).toBe(false)
    expect(evaluate(c, a(undefined))).toBe(false)
    expect(evaluate(c, a(0))).toBe(true)
    expect(evaluate(c, a(0, ''))).toBe(false)
  })

  it('all of agents idle or done', () => {
    const c: WatchCond = { kind: 'all-idle', tickets: [135, 138] }
    const agents = (w135: boolean, w138: boolean): WatchFacts =>
      facts({
        agents: { 135: { working: w135, idleSince: T0 }, 138: { working: w138, idleSince: T0 } }
      })
    expect(evaluate(c, agents(true, false))).toBe(false)
    expect(evaluate(c, agents(false, false))).toBe(true)
    // An agent that is not there is not "done": the watch waits.
    expect(evaluate({ kind: 'all-idle', tickets: [135, 999] }, agents(false, false))).toBe(false)
  })

  it('a time', () => {
    expect(evaluate({ kind: 'time', at: T0 + 1 }, facts())).toBe(false)
    expect(evaluate({ kind: 'time', at: T0 }, facts())).toBe(true)
  })
})

describe('parseTime and describeCond', () => {
  it('reads "21:00" (tomorrow once passed) and "in 20 min"', () => {
    const at21 = parseTime('21:00', T0)!
    expect(new Date(at21).getHours()).toBe(21)
    expect(at21 - T0).toBe(3_600_000)
    expect(parseTime('at 19:30', T0)! - T0).toBe(23.5 * 3_600_000)
    expect(parseTime('in 20 min', T0)).toBe(T0 + 20 * 60_000)
    expect(parseTime('in 2 h', T0)).toBe(T0 + 2 * 3_600_000)
    expect(parseTime('soonish', T0)).toBeNull()
    expect(parseTime('25:00', T0)).toBeNull()
  })

  it('says each condition in a few words', () => {
    expect(describeCond({ kind: 'load-below', n: 30 })).toBe('load < 30')
    expect(describeCond({ kind: 'idle', ticket: 135, minutes: 10 })).toBe('#135 idle 10 min')
    expect(describeCond({ kind: 'on-main', ticket: 136 })).toBe('#136 on main')
    expect(describeCond({ kind: 'all-idle', tickets: [135, 138] })).toBe('#135, #138 idle or done')
    expect(describeCond({ kind: 'time', at: parseTime('21:00', T0)! })).toBe('21:00')
  })
})

describe('checkWatches', () => {
  it('a one-shot watch fires once and is gone', () => {
    const w = watch({})
    const high = checkWatches([w], facts({ load1: 45 }))
    expect(high.fired).toEqual([])
    expect(high.keep).toEqual([w])
    const low = checkWatches(high.keep, facts({ load1: 13 }))
    expect(low.fired.map((x) => x.id)).toEqual(['w'])
    expect(low.keep).toEqual([])
    expect(checkWatches(low.keep, facts({ load1: 13 })).fired).toEqual([])
  })

  it('a repeating watch fires again only after it was false in between', () => {
    let list = [watch({ repeat: true })]
    const step = (load1: number): number => {
      const r = checkWatches(list, facts({ load1 }))
      list = r.keep
      return r.fired.length
    }
    expect(step(13)).toBe(1)
    expect(step(12)).toBe(0)
    expect(step(40)).toBe(0)
    expect(step(10)).toBe(1)
    expect(list).toHaveLength(1)
  })

  it('a watch that never comes true expires after a day (a time never expires early)', () => {
    const old = watch({ createdAt: T0 - WATCH_MAX_AGE_MS - 1 })
    const r = checkWatches([old], facts({ load1: 45 }))
    expect(r.expired).toEqual([old])
    expect(r.keep).toEqual([])
  })

  it('the wake-up names the watch and reads as a quiet notice', () => {
    const msg = watchMessage(watch({}), facts({ load1: 13 }))
    expect(msg).toMatch(/^\[Superagent\] Watch "load < 30" fired: the load is 13\.0\./)
    expect(msg).toContain('send the four agents on')
    const v = describeNotice(msg)
    expect(v.kind).toBe('watch')
    expect(v.label).toContain('load < 30')
  })
})

describe('heartbeat', () => {
  const base = {
    now: T0,
    lastActivity: T0 - HEARTBEAT_AFTER_MS,
    promises: ['run the e2e once the load drops'],
    waiting: [{ ticket: 135, title: 'Estimated progress', why: 'CPU' }],
    load1: 13,
    mainBusy: false,
    typing: false,
    lastSig: null
  }

  it('wakes Main after 10 quiet minutes with what each agent waits on and the load', () => {
    const d = heartbeatDecision(base)
    expect(d.send).toBe(true)
    if (!d.send) return
    expect(d.text).toMatch(/^\[Superagent\] heartbeat: nothing happened for 10 min\./)
    expect(d.text).toContain('#135 "Estimated progress" waits on CPU')
    expect(d.text).toContain('The load is 13.0')
    expect(describeNotice(d.text).kind).toBe('heartbeat')
  })

  it('never twice for the same state of things, even as the load moves', () => {
    const first = heartbeatDecision(base)
    if (!first.send) throw new Error('expected a heartbeat')
    const later = { ...base, now: T0 + 3 * HEARTBEAT_AFTER_MS, load1: 22, lastSig: first.sig }
    expect(heartbeatDecision(later).send).toBe(false)
    // Something changed: one more.
    expect(
      heartbeatDecision({
        ...later,
        waiting: [...base.waiting, { ticket: 138, title: 'Icons', why: 'CI' }]
      }).send
    ).toBe(true)
  })

  it('never again for the same list, however long it stays the same (no re-sends)', () => {
    const first = heartbeatDecision(base)
    if (!first.send) throw new Error('expected a heartbeat')
    for (const later of [30 * 60_000, 4 * 3_600_000, 48 * 3_600_000])
      expect(heartbeatDecision({ ...base, now: T0 + later, lastSig: first.sig }).send).toBe(false)
  })

  it('a countdown or clock time in a wait is not a change; other words are', () => {
    expect(steadyWhy('the retry (agent: this chat, wakes in ~29 min)')).toBe(
      steadyWhy('the retry (agent: this chat, wakes in ~3 min)')
    )
    expect(steadyWhy('time: 07:00Z, it is 23:43Z now')).toBe(steadyWhy('time: 07:00Z, it is 01:46Z now'))
    expect(steadyWhy('silent for 13 min')).toBe(steadyWhy('silent for 2 h'))
    expect(steadyWhy('Release desktop 2.1.7-beta.2')).not.toBe(steadyWhy('Release desktop 2.1.7-beta.3'))
    expect(steadyWhy('build 245 for TestFlight')).not.toBe(steadyWhy('build 246 for TestFlight'))
  })

  it('not before 10 minutes, not with nothing waiting, not mid-turn, not while the person types', () => {
    expect(heartbeatDecision({ ...base, lastActivity: T0 - HEARTBEAT_AFTER_MS + 1 }).send).toBe(
      false
    )
    expect(heartbeatDecision({ ...base, promises: [], waiting: [] }).send).toBe(false)
    expect(heartbeatDecision({ ...base, mainBusy: true }).send).toBe(false)
    expect(heartbeatDecision({ ...base, typing: true }).send).toBe(false)
  })
})

describe('build-slot queue', () => {
  it('reads a wait on the load or a build slot', () => {
    expect(waitsOnLoad('waiting', 'CPU')).toBe(true)
    expect(waitsOnLoad('waiting', 'build slot')).toBe(true)
    expect(waitsOnLoad('waiting', 'CI')).toBe(false)
    expect(waitsOnLoad('working', 'CPU')).toBe(false)
    expect(waitsOnLoad('idle', 'not finished', 'I am waiting for the load to drop below 30.')).toBe(
      true
    )
  })

  it('sends the oldest on when the load is low, one at a time, the next after its turn ends', () => {
    const working = new Set<string>()
    let q: SlotQueue = { waiting: [], holders: [] }
    const step = (now: number, load1: number, waitingNow: string[]): string | null => {
      const r = stepSlotQueue(q, { now, load1, waitingNow, working: (id) => working.has(id) })
      q = r.queue
      return r.resume
    }
    expect(step(T0, 45, ['a', 'b'])).toBeNull()
    expect(step(T0 + 1000, 45, ['a', 'b', 'c'])).toBeNull()
    expect(q.waiting.map((w) => w.chatId)).toEqual(['a', 'b', 'c'])
    // The load drops: only the oldest goes.
    expect(step(T0 + 2000, 13, ['a', 'b', 'c'])).toBe('a')
    working.add('a')
    expect(step(T0 + 3000, 13, ['b', 'c'])).toBeNull()
    expect(q.holders.map((h) => h.chatId)).toEqual(['a'])
    // Its turn ends: the slot is free and the next goes.
    working.delete('a')
    expect(step(T0 + 4000, 13, ['b', 'c'])).toBe('b')
  })

  it('a run shorter than a tick still frees the slot', () => {
    let q: SlotQueue = { waiting: [], holders: [{ chatId: 'a', since: T0, started: false }] }
    const r = stepSlotQueue(q, {
      now: T0 + 30_000,
      load1: 10,
      waitingNow: ['b'],
      working: () => false,
      endedAfter: (id, t) => id === 'a' && t === T0
    })
    q = r.queue
    expect(r.resume).toBe('b')
  })

  it('with several slots, sends one on per tick up to the limit', () => {
    let q: SlotQueue = { waiting: [], holders: [] }
    const step = (now: number): string | null => {
      const r = stepSlotQueue(q, { now, load1: 13, waitingNow: ['a', 'b', 'c', 'd'], working: () => true, max: 3 })
      q = r.queue
      return r.resume
    }
    expect(step(T0)).toBe('a')
    expect(step(T0 + 30_000)).toBe('b')
    expect(step(T0 + 60_000)).toBe('c')
    expect(step(T0 + 90_000)).toBeNull() // three are at it: d waits
    expect(q.waiting.map((w) => w.chatId)).toEqual(['d'])
  })

  it('the resume message reads as a notice', () => {
    expect(
      describeNotice('[Superagent] The Mac is free now (load 13.0): go ahead with your run.').kind
    ).toBe('resume')
  })
})
