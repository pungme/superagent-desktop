import { describe, it, expect } from 'vitest'
import { fleetGroups, fleetOrder, sameRect } from './agent-fleet'
import { groupSessions, orderAgents, type ConductorSession } from '../../../shared/conductor'

const mk = (n: number, state: ConductorSession['state'], updatedAt: number): ConductorSession => ({
  chatId: `chat-${n}`,
  title: `Agent ${n}`,
  ticket: 100 + n,
  summary: '',
  status: 'idle',
  state,
  updatedAt
})

/** 17 agents, five of them working: the real shape of the user's project. */
const fleet = (tick: number): ConductorSession[] =>
  Array.from({ length: 17 }, (_, i) => {
    const state = i < 2 ? 'needs-you' : i < 7 ? 'working' : i < 14 ? 'waiting' : 'done'
    // A working agent streams: its updatedAt moves on every refresh, in a different order each time.
    return mk(i, state, state === 'working' ? 1000 + ((i * 7 + tick * 3) % 11) * 100 + tick : 10 + i)
  })

describe('the agents view is calm while nothing really changed', () => {
  it('keeps the list, the strip and the groups in place across 50 refreshes of streaming agents', () => {
    const first = fleet(0)
    const list = orderAgents(first, 'active').map((x) => x.chatId)
    const strip = fleetOrder(first).map((x) => x.chatId)
    const groups = JSON.stringify(fleetGroups(first).map((g) => g.items.map((x) => x.chatId)))
    let moves = 0
    for (let t = 1; t <= 50; t++) {
      const now = fleet(t)
      if (orderAgents(now, 'active').map((x) => x.chatId).join() !== list.join()) moves++
      if (fleetOrder(now).map((x) => x.chatId).join() !== strip.join()) moves++
      if (JSON.stringify(fleetGroups(now).map((g) => g.items.map((x) => x.chatId))) !== groups)
        moves++
      if (groupSessions(now).flatMap((g) => g.items.map((x) => x.chatId)).join() !== strip.join())
        moves++
    }
    expect(moves).toBe(0)
  })

  it('moves an agent only when its state really changes', () => {
    const a = fleet(0)
    const b = a.map((x) => (x.chatId === 'chat-3' ? { ...x, state: 'done' as const } : x))
    const before = orderAgents(a, 'active').map((x) => x.chatId)
    const after = orderAgents(b, 'active').map((x) => x.chatId)
    expect(after).not.toEqual(before)
    expect(after.indexOf('chat-3')).toBeGreaterThan(before.indexOf('chat-3'))
  })

  it('puts the newest agent (highest number) first and numberless ones after, by recency', () => {
    const old = { ...mk(1, 'waiting', 5), ticket: null }
    const old2 = { ...mk(2, 'waiting', 9), ticket: null }
    const order = orderAgents([old, mk(5, 'waiting', 1), old2, mk(7, 'waiting', 1)], 'active')
    expect(order.map((x) => x.chatId)).toEqual(['chat-7', 'chat-5', 'chat-2', 'chat-1'])
  })
})

describe('the dock ignores sub-pixel moves', () => {
  const r = { x: 100, y: 200, w: 640, h: 800 }
  it('same place within half a pixel is the same place', () => {
    expect(sameRect(r, { x: 100.3, y: 199.8, w: 640.4, h: 799.7 })).toBe(true)
  })
  it('a real move is not', () => {
    expect(sameRect(r, { ...r, h: 790 })).toBe(false)
    expect(sameRect(r, { ...r, x: 101 })).toBe(false)
  })
})
