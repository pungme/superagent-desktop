import { describe, expect, it } from 'vitest'
import {
  agentFinishedAt,
  finishBreakdown,
  finishes,
  tallyFinishes,
  type FinishAgent
} from './finished-work'

const DAY = 86_400_000
const dayOf = (ts: number): number => Math.floor(ts / DAY)
const T0 = 20_000 * DAY // "today" at midnight
const at = (d: number, h = 12): number => T0 + d * DAY + h * 3_600_000

const agent = (p: Partial<FinishAgent> & { id: string }): FinishAgent => ({
  state: null,
  stateAt: null,
  closedAt: null,
  lastTurnAt: null,
  reviewer: false,
  ...p
})

describe('agentFinishedAt', () => {
  it('Done by its own report finishes at its last turn end', () => {
    expect(agentFinishedAt(agent({ id: 'a', state: 'done', lastTurnAt: at(0, 9) }))).toBe(at(0, 9))
  })
  it('a Done mark by the person or the Conductor finishes when it was marked', () => {
    expect(
      agentFinishedAt(agent({ id: 'a', state: 'done', stateAt: at(0, 15), lastTurnAt: at(-2) }))
    ).toBe(at(0, 15))
  })
  it('closed while Ready to check counts; closed midway does not', () => {
    expect(
      agentFinishedAt(agent({ id: 'a', state: 'ready', closedAt: at(0, 16), lastTurnAt: at(0, 10) }))
    ).toBe(at(0, 10))
    expect(agentFinishedAt(agent({ id: 'b', state: 'waiting', closedAt: at(0, 16) }))).toBeNull()
    expect(agentFinishedAt(agent({ id: 'c', state: 'idle', closedAt: at(0, 16) }))).toBeNull()
  })
  it('an open agent that is not Done has not finished (Ready, Waiting, Needs you)', () => {
    for (const state of ['ready', 'waiting', 'needs-you', 'idle', 'later', null])
      expect(agentFinishedAt(agent({ id: 'a', state, lastTurnAt: at(0) }))).toBeNull()
  })
  it('a closed reviewer finished its review, unless it was asking the person', () => {
    expect(
      agentFinishedAt(
        agent({ id: 'r', state: 'idle', reviewer: true, closedAt: at(0, 12), lastTurnAt: at(0, 11) })
      )
    ).toBe(at(0, 11))
    expect(
      agentFinishedAt(agent({ id: 'r', state: 'needs-you', reviewer: true, closedAt: at(0) }))
    ).toBeNull()
    expect(agentFinishedAt(agent({ id: 'r', state: 'idle', reviewer: true }))).toBeNull()
  })
})

describe('finishes and their tally', () => {
  const agents = [
    agent({ id: 'a1', state: 'done', lastTurnAt: at(0, 9) }),
    agent({ id: 'a2', state: 'done', stateAt: at(0, 10) }),
    agent({ id: 'a3', state: 'ready', closedAt: at(0, 11), lastTurnAt: at(0, 8) }),
    agent({ id: 'a4', state: 'done', lastTurnAt: at(-3) }),
    agent({ id: 'a5', state: 'done', lastTurnAt: at(-3, 14) }),
    agent({ id: 'a6', state: 'done', lastTurnAt: at(-9) }),
    agent({ id: 'w', state: 'waiting', lastTurnAt: at(0) })
  ]
  const cards = [
    { chatId: 'a1', doneAt: at(0, 9) }, // the card a1 did: counted once, as the agent
    { chatId: 'a4', doneAt: at(0, 13) }, // a4 finished days ago; moving its card today is today's work
    { chatId: null, doneAt: at(0, 14) }, // a card nobody's agent did
    { chatId: null, doneAt: at(-3) }
  ]
  const list = finishes(agents, cards, dayOf)
  const t = tallyFinishes(list, dayOf(T0), dayOf)

  it("today: agents at Done or closed after finishing, plus board items no agent covered", () => {
    expect(t.today).toEqual({ total: 5, agents: 3, board: 2 })
  })
  it('the week and the best day use the same definition', () => {
    expect(t.week).toEqual({ total: 8, agents: 5, board: 3 })
    expect(t.best).toEqual({ day: dayOf(T0), total: 5 })
    expect(t.all).toEqual({ total: 9, agents: 6, board: 3 })
  })
  it('never counts an agent twice', () => {
    const ids = list.filter((f) => f.kind === 'agent').map((f) => f.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
  it('says the breakdown in words', () => {
    expect(finishBreakdown(t.today)).toBe('3 agents · 2 board items')
    expect(finishBreakdown({ total: 1, agents: 1, board: 0 })).toBe('1 agent')
  })
})
