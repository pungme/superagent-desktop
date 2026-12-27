import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createPersister, type PersistLive } from './keep-until-done'

let clock: number
let sent: string[]
let typing: boolean
let onIds: string[]
let stoppedAt: number
let store: { count: number; startedAt: number | null; note: string }
let live: PersistLive | null
let loaded: boolean
let stopped: boolean
let lastReply: string
let off: string[]
let p: ReturnType<typeof createPersister>
/** How long a continue takes to reach the agent (its folder is brought up to date first). */
let delivery: number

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
  stoppedAt = 0
  typing = false
  onIds = ['a', 'b']
  lastReply = ''
  off = []
  delivery = 0
  p = createPersister({
    now: () => Date.now(),
    facts: () => live,
    runStore: {
      get: () => ({ count: store.count, startedAt: store.startedAt, note: store.note }),
      bump: () => void store.count++,
      restart: () => {
        store.count = 0
        store.startedAt = Date.now()
        store.note = ''
      },
      note: (_id, note) => void (store.note = note)
    },
    send: async (_id, text, mayGo) => {
      if (delivery) await new Promise((r) => setTimeout(r, delivery))
      if (!mayGo()) return { ok: false }
      sent.push(text)
      p.onEvent('a', { kind: 'user', text, source: 'superagent' })
      return { ok: true }
    },
    stopped: () => stopped,
    stoppedAt: () => stoppedAt,
    typing: () => typing,
    isLimitText: (t) => /hit your .*limit/i.test(t),
    lastReply: () => lastReply,
    switchedOn: () => onIds,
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
        p.onEvent('a', { kind: 'user', text, source: 'superagent' })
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

describe('"Until done" in any chat', () => {
  it('no progress: three tries, then it stops, says why, and a restart does not try again', async () => {
    await turn('Next I will look.', true, 1)
    for (let i = 0; i < 6; i++) {
      await wait(11 * 60_000)
      await turn('Next I will look.', true, 0)
    }
    await wait(60 * 60_000)
    expect(sent).toHaveLength(3)
    expect(store.note).toBe('Stopped, no progress: 3 tries in a row changed nothing')
    lastReply = 'Next I will look.'
    p.sweep(0)
    await wait(60 * 60_000)
    expect(sent).toHaveLength(3)
    // The person writes: a new run, the reason is gone.
    p.onEvent('a', { kind: 'user', text: 'look in the store' })
    expect(store.note).toBe('')
    await turn('Found it. Next I will fix it.')
    await wait(5_000)
    expect(sent).toHaveLength(4)
  })

  it('turned on with no run yet: a restart starts nothing by itself', async () => {
    store.startedAt = null
    lastReply = 'Next I will do more.'
    p.sweep(0)
    await wait(60 * 60_000)
    expect(sent).toHaveLength(0)
  })

  it('a restart keeps the count and the clock', async () => {
    onIds = ['a']
    store.count = 49
    lastReply = 'Next I will do more.'
    p.sweep(8_000)
    await wait(60 * 60_000)
    expect(sent).toHaveLength(1)
    expect(store.count).toBe(50)
    await turn('Next I will do even more.')
    await wait(60 * 60_000)
    expect(sent).toHaveLength(1)
    expect(store.note).toMatch(/50 continues/)
  })

  it('an open permission: nothing is sent, and the panel says it waits for the person', async () => {
    live = { ...base, needsPerson: true }
    await turn('Running the command.')
    await wait(60 * 60_000)
    expect(sent).toHaveLength(0)
    expect(store.note).toMatch(/^Waiting for you: /)
  })

  it('a permission that opens during the pause is seen before anything goes', async () => {
    await turn('Next I will do more.')
    live = { ...base, needsPerson: true }
    await wait(60_000)
    expect(sent).toHaveLength(0)
  })

  it('switched off during the pause: nothing goes', async () => {
    await turn('Next I will do more.')
    live = null
    await wait(60_000)
    expect(sent).toHaveLength(0)
  })

  it('a Stop that ends the process (no turn end follows) switches it off, also during the pause', async () => {
    p.onEvent('a', { kind: 'tool' })
    p.personStopped('a')
    await wait(10_000)
    expect(off).toEqual(['You stopped it'])
    await turn('Next I will do more.')
    p.personStopped('a')
    await wait(60 * 60_000)
    expect(sent).toHaveLength(0)
  })

  it('looks again when an agent of Main stopped, but never past a stop or a question', async () => {
    live = { ...base, main: { working: 0, open: 0 } }
    await turn('Sent #12 its next step.')
    expect(store.note).toMatch(/^Nothing is left/)
    live = { ...base, main: { working: 0, open: 1 } }
    lastReply = 'Sent #12 its next step.'
    p.lookAgain('a')
    await wait(10_000)
    expect(sent).toHaveLength(1)
    for (const note of ['Stopped, no progress: x', 'Paused at $210 this run', 'Waiting for you: x']) {
      store.note = note
      p.lookAgain('a')
      await wait(60_000)
    }
    expect(sent).toHaveLength(1)
  })

  it('waits while the person is writing', async () => {
    typing = true
    await turn('Next I will do more.')
    await wait(60_000)
    expect(sent).toHaveLength(0)
    typing = false
    await wait(16_000)
    expect(sent).toHaveLength(1)
  })

  it('"stop, and do this instead" keeps the mode on; a Stop with nothing after it does not', async () => {
    stopped = true
    stoppedAt = Date.now()
    await turn('Half way', false)
    p.onEvent('a', { kind: 'user', text: 'use the other file' })
    await wait(500)
    await turn('Changed it there. Next I will test it.')
    await wait(10_000)
    expect(off).toEqual([])
    expect(sent).toHaveLength(1)
    stoppedAt = Date.now()
    await turn('Testing', false)
    await wait(10_000)
    expect(off).toEqual(['You stopped it'])
    expect(sent).toHaveLength(1)
  })
})

describe('the independent review of 2026-12-27: Stop, and what is on its way', () => {
  const NEXT = 'Next I will do more.'

  it('Stop, then a quit within the grace: the restart does not send it on, and the switch goes off', async () => {
    onIds = ['a']
    p.onEvent('a', { kind: 'tool' })
    p.personStopped('a')
    await wait(1_000)
    p.stop() // the app quits; only the store is left
    expect(store.note).toBe('Stopped by you')
    lastReply = NEXT
    const before = sent.length
    p.sweep(0)
    await wait(60 * 60_000)
    expect(sent).toHaveLength(before)
    expect(off).toEqual(['You stopped it'])
  })

  it('Stop just before its turn in the restart sweep counts', async () => {
    onIds = ['x', 'a']
    lastReply = NEXT
    const only = live
    p.sweep(8_000)
    await wait(6_000)
    const before = sent.length
    p.personStopped('a')
    await wait(60_000)
    live = only
    expect(off).toEqual(['You stopped it'])
    expect(sent.length).toBe(before)
  })

  it('Stop, Off or a message of the person while a continue is on its way: it does not arrive', async () => {
    delivery = 5_000
    await turn(NEXT)
    await wait(4_000)
    p.personStopped('a')
    await wait(60_000)
    expect(sent).toHaveLength(0)
    expect(off).toEqual(['You stopped it'])

    p.kick('a')
    await turn(NEXT)
    await wait(4_000)
    p.switched('a')
    live = null
    await wait(60_000)
    expect(sent).toHaveLength(0)
  })

  it('the person writing while a continue is on its way starts a new run', async () => {
    delivery = 5_000
    store.count = 1
    await turn(NEXT)
    await wait(4_000)
    p.onEvent('a', { kind: 'user', text: 'do the footer first' })
    await wait(10_000)
    expect(sent).toHaveLength(0)
    expect(store.count).toBe(0)
    await turn(NEXT)
    await wait(10_000)
    expect(sent).toHaveLength(1)
    expect(store.count).toBe(1)
  })

  it('Stop, then On again: the old Stop does not switch it off', async () => {
    stopped = true
    stoppedAt = Date.now()
    p.personStopped('a')
    await wait(1_000)
    lastReply = NEXT
    p.kick('a')
    await wait(5_000)
    expect(sent).toHaveLength(1)
    await turn('Step one is in. Next I will do step two.')
    await wait(5_000)
    expect(off).toEqual([])
    expect(sent).toHaveLength(2)
  })

  it('on, but no run yet: a turn a notice started is not sent on', async () => {
    store.startedAt = null
    p.onEvent('a', { kind: 'user', text: '[Superagent] The build is out.', source: 'superagent' })
    await turn(NEXT)
    await wait(60 * 60_000)
    expect(sent).toHaveLength(0)
    p.onEvent('a', { kind: 'user', text: 'go on then' })
    await turn(NEXT)
    await wait(5_000)
    expect(sent).toHaveLength(1)
  })

  it('a permission denied in the turn holds it until the person writes, also after a restart', async () => {
    onIds = ['a']
    p.onEvent('a', { kind: 'tool' })
    p.denied('a', 'Bash git push', Date.now())
    expect(store.note).toMatch(/^Waiting for you: you did not allow/) // at once: a quit now must not lose it
    await turn('I will try it another way. Next I will use the API.')
    await wait(60 * 60_000)
    expect(sent).toHaveLength(0)
    expect(store.note).toBe('Waiting for you: you did not allow a step it asked for')
    lastReply = 'I will try it another way. Next I will use the API.'
    p.sweep(0)
    await wait(60 * 60_000)
    expect(sent).toHaveLength(0)
    p.onEvent('a', { kind: 'user', text: 'fine, use the API' })
    await turn('The API works. Next I will test it.')
    await wait(5_000)
    expect(sent).toHaveLength(1)
  })
})

describe('the second review of 2026-12-27', () => {
  const NEXT = 'Next I will do more.'
  it('a card from before the last message says nothing about this run', async () => {
    const asked = Date.now()
    await wait(1_000)
    p.onEvent('a', { kind: 'user', text: 'do this instead' })
    p.denied('a', 'Bash git push', asked) // it times out later
    await turn(NEXT)
    await wait(5_000)
    expect(sent).toHaveLength(1)
  })
  it('a later yes to the same step ends the no; a yes to another does not', async () => {
    p.denied('a', 'Bash git push', Date.now())
    p.allowed('a', 'Bash ls')
    expect(store.note).toMatch(/^Waiting for you/)
    p.allowed('a', 'Bash git push')
    expect(store.note).toBe('')
    await turn(NEXT)
    await wait(5_000)
    expect(sent).toHaveLength(1)
  })
  it('another notice that arrives first takes back the continue on its way', async () => {
    delivery = 5_000
    await turn(NEXT)
    await wait(4_000)
    p.onEvent('a', { kind: 'user', text: '[Superagent] #12 finished.', source: 'superagent' })
    await wait(60_000)
    expect(sent).toHaveLength(0)
    await turn(NEXT)
    await wait(10_000)
    expect(sent).toHaveLength(1)
    expect(store.count).toBe(1)
  })
})
