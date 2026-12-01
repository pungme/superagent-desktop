import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStallWatcher, type LiveFacts } from './conductor-stall'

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
      await vi.advanceTimersByTimeAsync(61_000)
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
