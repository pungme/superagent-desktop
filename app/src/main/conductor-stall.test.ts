import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStallWatcher, endForConductor, type LiveFacts, type StallDeps } from './conductor-stall'

const LIMIT = "You've hit your 5-hour limit · resets 12pm (Europe/Berlin) · out of usage credits"

function setup(over: Partial<LiveFacts> = {}, room?: () => boolean) {
  const sent: { chatId: string; text: string }[] = []
  const gaveUp: string[] = []
  let live: LiveFacts = {
    working: false,
    closed: false,
    state: 'waiting',
    why: 'not finished',
    needsPerson: false,
    background: 0,
    keeperPending: false,
    keepOff: false,
    handMarked: false,
    held: false,
    openTasks: null,
    limitScheduled: false,
    limitAsk: false,
    ...over
  }
  const w = createStallWatcher({
    now: () => Date.now(),
    facts: (id) => (id === 'wk' ? live : null),
    send: async (chatId, text) => {
      sent.push({ chatId, text })
      return { ok: true }
    },
    stopped: () => false,
    isLimitText: (t) => t.startsWith("You've hit your"),
    gaveUp: (_id, note) => gaveUp.push(note),
    room
  })
  const turn = (reply: string, ok = true, tools = 2): void => {
    for (let i = 0; i < tools; i++) w.onEvent('wk', { kind: 'tool' })
    w.onEvent('wk', { kind: 'assistant', text: reply })
    w.onEvent('wk', { kind: 'turn_end', ok })
  }
  return { w, sent, gaveUp, turn, set: (o: Partial<LiveFacts>) => (live = { ...live, ...o }) }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-30T11:55:00+01:00'))
})
afterEach(() => vi.useRealTimers())

describe('the stall watcher', () => {
  it('waits while the most agents are working (ACTIVE_MAX), then resumes when one finishes', async () => {
    let free = false
    const { sent, turn } = setup({}, () => free)
    turn('Layout numbers are identical. Checking which crops it hits.')
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(sent).toHaveLength(0)
    free = true
    await vi.advanceTimersByTimeAsync(61_000)
    expect(sent).toHaveLength(1)
  })

  it('resumes an agent that stopped mid-work about a minute later, once', async () => {
    const { sent, turn } = setup()
    turn('Layout numbers are identical. Checking which crops it hits.')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(sent).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(35_000)
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toMatch(/^\[Conductor\] Continue from where you stopped/)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(sent).toHaveLength(1)
  })

  it('carries on an agent whose automatic retries ran out, though its last words are only the error', async () => {
    const { w, sent } = setup()
    w.onEvent('wk', { kind: 'assistant', text: 'API Error: 500 Internal server error' })
    w.onEvent('wk', endForConductor({ kind: 'turn_end', ok: true, paused: true }))
    await vi.advanceTimersByTimeAsync(65_000)
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toContain('your last turn ended before it finished')
  })

  it('a message from the person or Main in between wins: nothing is sent', async () => {
    const { w, sent, turn } = setup()
    turn('Now running the tests.')
    await vi.advanceTimersByTimeAsync(20_000)
    w.onEvent('wk', { kind: 'user', text: 'actually, stop and do X' })
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(sent).toHaveLength(0)
  })

  it('after a usage limit, the account switch restarting it within 20 s means no second message', async () => {
    const { w, sent, turn } = setup()
    turn(LIMIT, false, 3)
    await vi.advanceTimersByTimeAsync(300)
    // agent.ts sends the instruction again on the new account (a user event), and it works.
    w.onEvent('wk', { kind: 'user', text: 'Design task in the Superagent desktop app…' })
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(sent).toHaveLength(0)
  })

  it('after a usage limit the switch did not act on, it resumes right after the window', async () => {
    const { sent, turn } = setup()
    turn(LIMIT, false, 3)
    await vi.advanceTimersByTimeAsync(21_000)
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toContain('your turn was cut by a usage limit')
  })

  it('caps one agent: three resumes in a run, then a quiet note and no more', async () => {
    const { w, sent, gaveUp, turn } = setup()
    for (let i = 0; i < 4; i++) {
      turn(`Step ${i}. Checking the next file.`)
      await vi.advanceTimersByTimeAsync(9 * 60_000)
      // Our own resume comes back as a user event marked as Superagent's.
      if (sent.length > i)
        w.onEvent('wk', { kind: 'user', text: sent[i].text, source: 'superagent' })
    }
    expect(sent).toHaveLength(3)
    expect(gaveUp).toHaveLength(1)
    expect(gaveUp[0]).toMatch(/^Stopped: /)
  })

  it('waits while background work runs, then resumes once it is gone and nothing started', async () => {
    const { sent, turn, set } = setup({ background: 1 })
    turn('Started the e2e run in the background. Checking its output next.')
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(sent).toHaveLength(0)
    set({ background: 0 })
    await vi.advanceTimersByTimeAsync(31_000)
    expect(sent).toHaveLength(1)
  })

  it('never touches a chat that is not a Conductor worker', async () => {
    const { w, sent } = setup()
    w.onEvent('other', { kind: 'assistant', text: 'Checking.' })
    w.onEvent('other', { kind: 'turn_end', ok: false })
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(sent).toHaveLength(0)
  })
})

describe('a network outage is not a stall (2026-12-11, #243)', () => {
  const NET = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"

  it('retries with a growing pause, never counts against the caps, and never gives up', async () => {
    const s = setup({ state: 'waiting', why: 'the send, watched by a monitor' })
    s.turn(NET, true, 0)
    // 2 minutes after the failure: the first retry goes.
    await vi.advanceTimersByTimeAsync(119_000)
    expect(s.sent).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(s.sent).toHaveLength(1)
    expect(s.sent[0].text).toContain('network outage')
    // The network is still down: it fails again, and the next try is 4 minutes later.
    s.turn(NET, true, 0)
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(s.sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(s.sent).toHaveLength(2)
    // Six more outages in a row: far past the 3-resume cap, still no "Stopped" note.
    for (let i = 0; i < 6; i++) {
      s.turn(NET, true, 0)
      await vi.advanceTimersByTimeAsync(11 * 60_000)
    }
    expect(s.sent.length).toBeGreaterThanOrEqual(8)
    expect(s.gaveUp).toEqual([])
  })

  it('goes on for hours (12 h window), where an ordinary stall stops after 30 minutes', async () => {
    const s = setup({ state: 'waiting', why: 'not finished' })
    s.turn(NET, true, 0)
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(11 * 60_000)
      s.turn(NET, true, 0)
    }
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(s.sent.length).toBeGreaterThan(3)
  })

  it('waits while the Mac is offline and sends once the lookup works', async () => {
    let online = false
    const sent: string[] = []
    const w = createStallWatcher({
      now: () => Date.now(),
      facts: () => ({
        working: false,
        closed: false,
        state: 'waiting',
        why: 'not finished',
        needsPerson: false,
        background: 0,
        keeperPending: false,
        keepOff: false,
        handMarked: false,
        held: false,
        openTasks: null,
        limitScheduled: false,
        limitAsk: false
      }),
      send: async (_id, text) => (sent.push(text), { ok: true }),
      stopped: () => false,
      isLimitText: () => false,
      online: async () => online
    })
    w.onEvent('wk', { kind: 'assistant', text: NET })
    w.onEvent('wk', { kind: 'turn_end', ok: true })
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(sent).toHaveLength(0)
    online = true
    await vi.advanceTimersByTimeAsync(61_000)
    expect(sent).toHaveLength(1)
  })

  it('recheckNetwork (the Mac woke) tries again at once, not at the next backoff step', async () => {
    const s = setup({ state: 'waiting', why: 'not finished' })
    s.turn(NET, true, 0)
    await vi.advanceTimersByTimeAsync(130_000)
    s.turn(NET, true, 0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(s.sent).toHaveLength(1)
    s.w.recheckNetwork()
    await vi.advanceTimersByTimeAsync(130_000)
    expect(s.sent).toHaveLength(2)
  })

  it('an ordinary stall is unchanged: 3 resumes, then the note', async () => {
    const s = setup({ state: 'waiting', why: 'not finished' })
    for (let i = 0; i < 3; i++) {
      s.turn('Now running the tests.', true, 3 + i)
      await vi.advanceTimersByTimeAsync(9 * 60_000)
    }
    s.turn('Now running the tests.', true, 9)
    await vi.advanceTimersByTimeAsync(9 * 60_000)
    expect(s.sent).toHaveLength(3)
    expect(s.gaveUp).toHaveLength(1)
  })
})


describe('the watchdog (2026-12-17: agents sat in Stopped for hours)', () => {
  const mk = (live: Partial<LiveFacts> = {}, deps: Partial<StallDeps> = {}) => {
    const sent: { chatId: string; text: string }[] = []
    const notes: string[] = []
    const escalated: { id: string; note: string; last: string }[] = []
    const base: LiveFacts = {
      working: false, closed: false, state: 'idle', why: 'stopped on an error', needsPerson: false,
      background: 0, keeperPending: false, keepOff: false, handMarked: false, held: false,
      openTasks: null, limitScheduled: false, limitAsk: false
    }
    // 17 agents, several stopped on different errors; ids a0..a16
    const facts = new Map<string, LiveFacts>()
    const turns = new Map<string, { ok: boolean; reply: string; tools: number }>()
    for (let i = 0; i < 17; i++) facts.set(`a${i}`, { ...base, ...live })
    const w = createStallWatcher({
      now: () => Date.now(),
      facts: (id) => facts.get(id) ?? null,
      lastTurn: (id) => turns.get(id) ?? null,
      send: async (chatId, text) => {
        sent.push({ chatId, text })
        return { ok: true }
      },
      stopped: () => false,
      isLimitText: (t) => t.startsWith("You've hit your"),
      resumed: (id, _w, i) => notes.push(`${id}:${i.n}`),
      escalate: (id, note, last) => escalated.push({ id, note, last }),
      ...deps
    })
    return { w, sent, notes, escalated, facts, turns }
  }

  it('sweeps agents stopped hours ago on different errors, once each, and never those it must not touch', async () => {
    const { w, sent, facts, turns } = mk()
    turns.set('a0', { ok: false, reply: 'API Error: 500 internal server error', tools: 0 })
    turns.set('a1', { ok: false, reply: "You've hit your 5-hour limit · resets 12pm", tools: 0 })
    turns.set('a2', { ok: false, reply: 'API Error: Connection error. fetch failed', tools: 0 })
    turns.set('a3', { ok: true, reply: 'Now running the tests.', tools: 4 })
    turns.set('a4', { ok: true, reply: 'Done. Everything is merged.\n\nDONE', tools: 4 })
    facts.set('a5', { ...facts.get('a5')!, needsPerson: true })
    turns.set('a5', { ok: false, reply: 'API Error: 500', tools: 0 })
    facts.set('a6', { ...facts.get('a6')!, handMarked: true })
    turns.set('a6', { ok: false, reply: 'API Error: 500', tools: 0 })
    facts.set('a7', { ...facts.get('a7')!, keepOff: true })
    turns.set('a7', { ok: false, reply: 'API Error: 500', tools: 0 })
    facts.set('a8', { ...facts.get('a8')!, working: true })
    turns.set('a8', { ok: false, reply: 'API Error: 500', tools: 0 })
    w.sweep([...facts.keys()])
    await vi.advanceTimersByTimeAsync(5_000)
    // the network outage waits on its own back-off (shared/network-failure.ts), not the 1-minute one
    expect(sent.map((s) => s.chatId).sort()).toEqual(['a0', 'a1', 'a3'])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(sent.map((s) => s.chatId)).toContain('a2')
    sent.splice(0, sent.length, ...sent.slice(0, 3))
    // a second sweep while they work again does nothing; the cooldown is the back-off
    w.sweep([...facts.keys()])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sent.length).toBe(3)
  })

  it('backs off 1, 2, 4 min, gives up after 3 failed revivals and tells Main once with the last error', async () => {
    const { w, sent, notes, escalated, turns } = mk()
    turns.set('a0', { ok: false, reply: 'API Error: 500 internal server error', tools: 0 })
    const times: number[] = []
    const t0 = Date.now()
    for (let i = 0; i < 12; i++) {
      w.sweep(['a0'])
      await vi.advanceTimersByTimeAsync(30_000)
      if (sent.length > times.length) {
        times.push(Date.now() - t0)
        w.onEvent('a0', { kind: 'user', text: sent[sent.length - 1].text, source: 'superagent' })
        w.onEvent('a0', { kind: 'tool' })
        w.onEvent('a0', { kind: 'tool' })
        w.onEvent('a0', { kind: 'assistant', text: `Retry ${i}: API Error: 500 internal server error` })
        w.onEvent('a0', { kind: 'turn_end', ok: false })
      }
      await vi.advanceTimersByTimeAsync(60_000)
    }
    expect(sent).toHaveLength(3)
    expect(notes).toEqual(['a0:1', 'a0:2', 'a0:3'])
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(90_000)
    expect(times[2] - times[1]).toBeGreaterThanOrEqual(3 * 60_000)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    w.sweep(['a0'])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(escalated).toHaveLength(1)
    expect(escalated[0].last).toContain('API Error: 500')
    expect(sent).toHaveLength(3)
  })
})

describe('Stop after the turn has ended', () => {
  /** As the app wires it: `stopped` forgets after a minute, `stoppedAt` does not. */
  const rig = (why = 'stopped on an error') => {
    const sent: string[] = []
    let stoppedAt = 0
    const w = createStallWatcher({
      now: () => Date.now(),
      facts: () => ({
        working: false, closed: false, state: 'waiting', why, needsPerson: false, background: 0, keeperPending: false,
        keepOff: false, handMarked: false, held: false, openTasks: null, limitScheduled: false, limitAsk: false
      }),
      send: async (_id, text) => (sent.push(text), { ok: true }),
      stopped: () => Date.now() - stoppedAt < 60_000,
      stoppedAt: () => stoppedAt,
      lastTurn: () => ({ ok: false, reply: 'API Error: 500', tools: 0 }),
      isLimitText: () => false
    })
    const end = (data: { ok: boolean; paused?: boolean }): void => {
      w.onEvent('a', { kind: 'assistant', text: 'API Error: 500 Internal server error' })
      w.onEvent('a', endForConductor({ kind: 'turn_end', ...data }))
    }
    return { w, sent, end, stop: () => (stoppedAt = Date.now()), write: () => w.onEvent('a', { kind: 'user', text: 'go on' }) }
  }
  const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

  for (const [name, data] of [
    ['the retries ran out', { ok: true, paused: true }],
    ['an ordinary failed turn', { ok: false }]
  ] as const) {
    it(`${name}: Stop 10 s later holds, for good`, async () => {
      const r = rig()
      r.end(data)
      await wait(10_000)
      r.stop()
      await wait(20 * 60_000)
      r.w.sweep(['a'])
      await wait(20 * 60_000)
      expect(r.sent).toHaveLength(0)
    })
    it(`${name}: Stop during the longer pause after a resume holds too`, async () => {
      const r = rig()
      r.end(data)
      await wait(61_000)
      expect(r.sent).toHaveLength(1)
      r.w.onEvent('a', { kind: 'user', source: 'superagent', text: r.sent[0] })
      r.end(data)
      await wait(10_000)
      r.stop()
      await wait(10 * 60_000)
      expect(r.sent).toHaveLength(1)
    })
    it(`${name}: a new message after the Stop is a new run, also within the minute`, async () => {
      const r = rig()
      r.end(data)
      await wait(10_000)
      r.stop()
      await wait(5_000)
      r.write()
      await wait(5_000)
      r.end(data)
      await wait(61_000)
      expect(r.sent).toHaveLength(1)
    })
  }

  it('the sweep, with no turn held, leaves a stopped agent alone until someone writes', async () => {
    const r = rig()
    r.stop()
    await wait(5 * 60_000)
    r.w.sweep(['a'])
    await wait(5 * 60_000)
    expect(r.sent).toHaveLength(0)
  })

  it('Stop while the network is being looked at holds', async () => {
    let answer: (up: boolean) => void = () => undefined
    const sent: string[] = []
    let stoppedAt = 0
    const w = createStallWatcher({
      now: () => Date.now(),
      facts: () => ({
        working: false, closed: false, state: 'waiting', why: 'stopped on an error', needsPerson: false, background: 0,
        keeperPending: false, keepOff: false, handMarked: false, held: false, openTasks: null, limitScheduled: false, limitAsk: false
      }),
      send: async (_id, text) => (sent.push(text), { ok: true }),
      stopped: () => false,
      stoppedAt: () => stoppedAt,
      isLimitText: () => false,
      online: () => new Promise((done) => (answer = done))
    })
    w.onEvent('a', { kind: 'assistant', text: "API Error: Can't reach the API server (ENOTFOUND)" })
    w.onEvent('a', { kind: 'turn_end', ok: false })
    await wait(125_000)
    stoppedAt = Date.now()
    answer(true)
    await wait(1_000)
    expect(sent).toHaveLength(0)
  })
})
