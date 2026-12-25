import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createPersister, type PersistLive } from './keep-until-done'

let clock: number
let sent: string[]
let store: { count: number; startedAt: number; note: string }
let live: PersistLive | null
let loaded: boolean
let stopped: boolean
let lastReply: string
let off: string[]
let p: ReturnType<typeof createPersister>

const base: PersistLive = {
  on: true,
  closed: false,
  working: false,
  needsPerson: false,
  handMarked: false,
  held: false,
  background: 0,
  limitScheduled: false,
  limitAsk: false
}

beforeEach(() => {
  vi.useFakeTimers()
  clock = 1_800_000_000_000
  vi.setSystemTime(clock)
  sent = []
  store = { count: 0, startedAt: clock, note: '' }
  live = { ...base }
  loaded = false
  stopped = false
  lastReply = ''
  off = []
  p = createPersister({
    now: () => Date.now(),
    facts: () => live,
    runStore: {
      get: () => ({ count: store.count, startedAt: store.startedAt }),
      bump: () => void store.count++,
      restart: () => {
        store.count = 0
        store.startedAt = Date.now()
        store.note = ''
      },
      note: (_id, note) => void (store.note = note)
    },
    send: async (_id, text) => {
      sent.push(text)
      p.onEvent('a', { kind: 'user', text })
      return { ok: true }
    },
    stopped: () => stopped,
    isLimitText: (t) => /hit your .*limit/i.test(t),
    lastReply: () => lastReply,
    switchedOn: () => ['a', 'b'],
    room: () => !loaded,
    turnOff: (_id, why) => void off.push(why),
    online: async () => true
  })
})
afterEach(() => {
  p.stop()
  vi.useRealTimers()
})

async function turn(reply: string, ok = true, tools = 2): Promise<void> {
  for (let i = 0; i < tools; i++) p.onEvent('a', { kind: 'tool' })
  p.onEvent('a', { kind: 'assistant', text: reply })
  p.onEvent('a', { kind: 'turn_end', ok })
  await vi.advanceTimersByTimeAsync(1_000)
}
const wait = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms)
}

describe('keep going until done (runtime)', () => {
  it('goes past the old cap of three, with a growing pause, until DONE', async () => {
    for (let i = 0; i < 8; i++) {
      await turn(`Step ${i} is in. Next I will do step ${i + 1}.`)
      await wait(11 * 60_000)
    }
    expect(sent.length).toBe(8)
    expect(store.count).toBe(8)
    await turn('Everything is checked.\n\nDONE')
    await wait(11 * 60_000)
    expect(sent.length).toBe(8)
    expect(store.note).toMatch(/DONE/)
  })

  it('waits while the Mac is loaded, one look a minute, and sends when there is room', async () => {
    loaded = true
    await turn('Next I will run the e2e.')
    await wait(10_000)
    expect(sent.length).toBe(0)
    await wait(5 * 60_000)
    expect(sent.length).toBe(0)
    loaded = false
    await wait(61_000)
    expect(sent.length).toBe(1)
  })

  it('never sends on top of an ask, and goes on after the person answers', async () => {
    await turn('Which one?\n\n```ask\n{"question":"A or B?","options":[{"label":"A"},{"label":"B"}]}\n```')
    await wait(60_000)
    expect(sent.length).toBe(0)
    p.onEvent('a', { kind: 'user', text: 'A please' })
    expect(store.count).toBe(0)
    await turn('Going with A. Next I will build it.')
    await wait(10_000)
    expect(sent.length).toBe(1)
  })

  it('a message from the person starts a new run (count and clock)', async () => {
    store.count = 40
    p.onEvent('a', { kind: 'user', text: 'also do the dark mode' })
    expect(store.count).toBe(0)
  })

  it('stops at the ceiling and says so on the card', async () => {
    store.count = 50
    await turn('Next I will keep at it.')
    await wait(60_000)
    expect(sent.length).toBe(0)
    expect(store.note).toMatch(/50 continues/)
  })

  it('stop means stop: the switch goes off and nothing is sent', async () => {
    stopped = true
    await turn('Working on it', false)
    await wait(11 * 60_000)
    expect(sent.length).toBe(0)
    expect(off).toEqual(['You stopped it'])
  })

  it('after a restart the sweep sends idle agents on, one after another, from their last reply', async () => {
    lastReply = 'Built the store. Next I will wire the menu.'
    p.sweep(8_000)
    await wait(2_000)
    expect(sent.length).toBe(1) // 'a' (live for both ids: the stand-in answers every chat)
    await wait(10_000)
    expect(sent.length).toBeGreaterThanOrEqual(1)
  })

  it('a usage limit: waits for the account switch, then goes on', async () => {
    await turn("You've hit your limit · resets 9pm", true, 0)
    await wait(10_000)
    expect(sent.length).toBe(0)
    await wait(15_000)
    expect(sent.length).toBe(1)
  })

  it('does not look at an agent without the switch', async () => {
    live = null
    await turn('Next I will do more.')
    await wait(60_000)
    expect(sent.length).toBe(0)
  })
})

describe('an outage says nothing about the agent', () => {
  const NET = "API Error: Can't reach the API server (ENOTFOUND)"

  it('after six tries offline a first short turn costs one strike, not seven', async () => {
    await turn('Step 1 is in. Next I will do step 2.')
    await wait(5_000)
    expect(sent).toHaveLength(1)
    for (let i = 0; i < 6; i++) {
      await turn(NET, false, 0)
      await wait(11 * 60_000)
    }
    expect(sent).toHaveLength(7)
    expect(store.count).toBe(1) // tries offline never count toward the ceiling
    await turn('Back online. Next I will do step 2.', true, 0)
    await wait(6_500) // 3 s doubled once, not once more for every offline try
    expect(sent).toHaveLength(8)
  })

  it('a turn that really got nowhere still slows it down', async () => {
    await turn('Step 1 is in. Next I will do step 2.')
    await wait(5_000)
    await turn('Next I will do step 2.', true, 0)
    await wait(3_500)
    expect(sent).toHaveLength(1)
    await wait(3_500)
    expect(sent).toHaveLength(2)
  })
})

describe('the cost line (token audit 2026-12-18, item 7)', () => {
  it('asks Main once instead of sending the agent on past $200', async () => {
    const asked: number[] = []
    let spent = 150
    p.stop()
    p = createPersister({
      now: () => Date.now(),
      facts: () => live,
      runStore: {
        get: () => ({ count: store.count, startedAt: store.startedAt }),
        bump: () => void store.count++,
        restart: () => undefined,
        note: (_id, note) => void (store.note = note)
      },
      send: async (_id, text) => {
        sent.push(text)
        p.onEvent('a', { kind: 'user', text })
        return { ok: true }
      },
      stopped: () => false,
      isLimitText: () => false,
      lastReply: () => '',
      switchedOn: () => ['a'],
      room: () => true,
      runCost: () => spent,
      costAsk: (_id, usd) => void asked.push(usd)
    })
    await turn('Ported 40 of 90 handlers; next I will do the rest.')
    await wait(5_000)
    expect(sent).toHaveLength(1)
    spent = 230
    await turn('Ported 60 of 90 handlers; next I will do the rest.')
    await wait(60_000)
    expect(sent).toHaveLength(1)
    expect(asked).toEqual([230])
    expect(store.note).toMatch(/^Paused at \$230 this run/)
  })
})
