import { describe, expect, it } from 'vitest'
import {
  busyLine,
  isBusy,
  jobWord,
  loadStateLines,
  nextFromQueue,
  QUEUE_GAP_MS,
  QUEUE_MAX_WAIT_MS,
  queuedReceipt,
  shortAge,
  slotPill,
  spawnDecision,
  shortStatusLine,
  statusLine,
  workerLoadNote
} from './conductor-load'

const calm = { load1: 4, cores: 18 }
const warm = { load1: 16, cores: 18 }
const busy = { load1: 89, cores: 18 }
const T = 1_800_000_000_000

describe('Main state block: the Mac lines', () => {
  it('says nothing while the Mac is calm and nothing heavy runs', () => {
    expect(
      loadStateLines({ sample: calm, agents: [], outside: [], queued: [], holdBack: true, now: T })
    ).toEqual([])
  })

  it('one line with the load and "busy" when high (the 89-on-18 morning)', () => {
    const [line, ...rest] = loadStateLines({
      sample: busy,
      agents: [],
      outside: [],
      queued: [],
      holdBack: true,
      now: T
    })
    expect(line).toBe('Mac load 89.0 on 18 cores (4.9×) — busy: hold new spawns.')
    expect(rest).toEqual([])
  })

  it('a warm Mac gets the load line without "busy"', () => {
    const lines = loadStateLines({
      sample: warm,
      agents: [],
      outside: [],
      queued: [],
      holdBack: true,
      now: T
    })
    expect(lines).toEqual(['Mac load 16.0 on 18 cores (0.9×).'])
  })

  it('per agent: which heavy job and for how long, running and waiting; outside work named', () => {
    const lines = loadStateLines({
      sample: busy,
      agents: [
        { who: '#103', kind: 'test', state: 'running', since: T - 4 * 60_000 },
        { who: '#105', kind: 'xcode', state: 'running', since: T - 72 * 60_000 },
        { who: '#104', kind: 'e2e', state: 'waiting', since: T - 2 * 60_000 },
        { who: '#106', kind: 'typecheck', state: 'waiting', since: T - 10_000 }
      ],
      outside: [{ name: 'Simulator iPhone 17 Pro (another project)', cpu: 143.4 }],
      queued: ['#107'],
      holdBack: true,
      now: T
    })
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe(
      'Mac load 89.0 on 18 cores (4.9×) — busy: hold new spawns; queued until it drops: #107.'
    )
    expect(lines[1]).toBe(
      'Heavy now: running #103 tests 4m, #105 iOS build 1h 12m; waiting for a build slot #104 e2e 2m, #106 typecheck <1m; ' +
        'outside Superagent Simulator iPhone 17 Pro (another project) 143% CPU (tell the person if it is in the way).'
    )
  })

  it('holding back switched off: still says busy, but not "hold"', () => {
    const [line] = loadStateLines({
      sample: busy,
      agents: [],
      outside: [],
      queued: [],
      holdBack: false,
      now: T
    })
    expect(line).toContain('busy (holding back is off)')
  })

  it('a long fleet stays on two lines', () => {
    const agents = Array.from({ length: 12 }, (_, i) => ({
      who: `#${101 + i}`,
      kind: 'test',
      state: 'waiting' as const,
      since: T
    }))
    const lines = loadStateLines({
      sample: busy,
      agents,
      outside: [],
      queued: [],
      holdBack: true,
      now: T
    })
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain('and 6 more')
  })

  it('words for each kind', () => {
    expect(['typecheck', 'test', 'e2e', 'build', 'xcode', 'simulator'].map(jobWord)).toEqual([
      'typecheck',
      'tests',
      'e2e',
      'app build',
      'iOS build',
      'simulator'
    ])
    expect(shortAge(30_000)).toBe('<1m')
    expect(shortAge(120 * 60_000)).toBe('2h')
  })
})

describe('the queue decision', () => {
  it('busy Mac: a spawn is held; calm: it starts', () => {
    expect(isBusy(busy)).toBe(true)
    expect(isBusy({ load1: 26, cores: 18 })).toBe(false) // under 1.5×: not yet
    expect(isBusy({ load1: 27, cores: 18 })).toBe(true)
    expect(isBusy({ load1: 30, cores: 18, busy: true })).toBe(true) // the latch wins
    expect(spawnDecision({ sample: busy, holdBack: true, queuedAhead: 0 })).toBe('queue')
    expect(spawnDecision({ sample: calm, holdBack: true, queuedAhead: 0 })).toBe('start')
  })

  it('the person asked for it now, or holding back is off: it starts whatever the load', () => {
    expect(spawnDecision({ sample: busy, holdBack: true, now: true, queuedAhead: 3 })).toBe('start')
    expect(spawnDecision({ sample: busy, holdBack: false, queuedAhead: 3 })).toBe('start')
  })

  it('a new spawn goes behind the held ones even once the load dropped', () => {
    expect(spawnDecision({ sample: calm, holdBack: true, queuedAhead: 1 })).toBe('queue')
  })

  it('starts the oldest held spawn once the load drops, one per gap', () => {
    const queue = [
      { id: 'b', since: T - 1000 },
      { id: 'a', since: T - 5000 }
    ]
    expect(
      nextFromQueue({ queue, sample: busy, holdBack: true, lastStartAt: 0, now: T })
    ).toBeNull()
    expect(nextFromQueue({ queue, sample: calm, holdBack: true, lastStartAt: 0, now: T })?.id).toBe(
      'a'
    )
    // Just started one: the one-minute load has not caught up yet.
    expect(
      nextFromQueue({ queue, sample: calm, holdBack: true, lastStartAt: T - 1000, now: T })
    ).toBeNull()
    expect(
      nextFromQueue({ queue, sample: calm, holdBack: true, lastStartAt: T - QUEUE_GAP_MS, now: T })
        ?.id
    ).toBe('a')
  })

  it('never loses a spawn: one held too long starts even on a busy Mac', () => {
    const queue = [{ id: 'a', since: T - QUEUE_MAX_WAIT_MS }]
    expect(nextFromQueue({ queue, sample: busy, holdBack: true, lastStartAt: T, now: T })?.id).toBe(
      'a'
    )
    expect(
      nextFromQueue({ queue: [], sample: calm, holdBack: true, lastStartAt: 0, now: T })
    ).toBeNull()
  })

  it('the receipt says "Queued: Mac busy" and how to start it anyway', () => {
    const r = queuedReceipt('#107 (id x)', busy, 2)
    expect(r.startsWith('Queued: Mac busy: load 89.0 on 18 cores, 2 ahead of it.')).toBe(true)
    expect(r).toContain('2 ahead of it')
    expect(r).toContain('start it anyway only if they want it now')
  })
})

describe('workers and the person', () => {
  it("a worker's note only while the Mac is busy: targeted tests, wait for a slot", () => {
    expect(workerLoadNote(calm)).toBe('')
    const n = workerLoadNote(busy)
    expect(n).toMatch(/^\[Superagent: the Mac is busy \(load 89\.0 on 18 cores/)
    expect(n).toContain('targeted tests')
    expect(n).toContain('build slot')
    expect(n.endsWith('\n\n')).toBe(true)
  })

  it('a waiting build reads "Waiting for a build slot", not "working"', () => {
    expect(slotPill({ slot: { state: 'waiting' } })).toBe('Waiting for a build slot')
    expect(slotPill({ slot: { state: 'running' } })).toBeNull()
    expect(slotPill({ queued: true })).toBe('Queued: Mac busy')
    expect(slotPill({})).toBeNull()
  })

  it('the header line', () => {
    expect(busyLine({ busy: true, waiting: 3, queued: 0 })).toBe(
      'Mac busy · 3 agents waiting for a build slot'
    )
    expect(busyLine({ busy: true, waiting: 1, queued: 2 })).toBe(
      'Mac busy · 1 agent waiting for a build slot · 2 queued'
    )
    expect(busyLine({ busy: false, waiting: 0, queued: 0 })).toBeNull()
    expect(busyLine({ busy: false, waiting: 2, queued: 0 })).toBe(
      '2 agents waiting for a build slot'
    )
  })

  it('the one status line of the header', () => {
    expect(statusLine({ busy: false, waiting: 0, queued: 0, running: 1, slots: 2 })).toBeNull()
    expect(statusLine({ busy: true, waiting: 0, queued: 1, running: 1, slots: 1 })).toBe(
      'Mac busy · 1 queued · 1/1 build slots'
    )
    expect(statusLine({ busy: true, waiting: 2, queued: 1 })).toBe(
      'Mac busy · 1 queued · 2 builds waiting'
    )
    expect(statusLine({ busy: true, waiting: 1, queued: 0 })).toBe('Mac busy · 1 build waiting')
    expect(statusLine({ busy: false, waiting: 2, queued: 0, running: 2, slots: null })).toBe(
      '2 builds waiting'
    )
    expect(statusLine({ busy: true, waiting: 0, queued: 0, running: 0, slots: 1 })).toBe('Mac busy')
  })

  it('the short status for a narrow header', () => {
    expect(shortStatusLine({ busy: true, waiting: 1, queued: 1 })).toBe(
      'Busy · 1 queued · 1 waiting'
    )
    expect(shortStatusLine({ busy: true, waiting: 0, queued: 0 })).toBe('Busy')
    expect(shortStatusLine({ busy: false, waiting: 0, queued: 3 })).toBe('3 queued')
    expect(shortStatusLine({ busy: false, waiting: 0, queued: 0 })).toBeNull()
  })
})
