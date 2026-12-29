import { describe, expect, it } from 'vitest'
import { planChats, baseOf } from './chats-delta'
import type { WireChat } from '../../shared/companion-protocol'

const s = (v: unknown): string => JSON.stringify(v)
const chat = (id: string, extra: Partial<WireChat> = {}): WireChat =>
  ({ id, workspaceId: 'w', title: id, updatedAt: 1, live: false, ...extra }) as WireChat
const list = (n: number): WireChat[] => Array.from({ length: n }, (_, i) => chat(`c${i}`))

describe('planChats', () => {
  it('sends the whole list when the phone holds none', () => {
    expect(planChats(null, list(4), s, true).plan.kind).toBe('full')
  })
  it('skips an identical list', () => {
    const l = list(4)
    expect(planChats(baseOf(l, s), list(4), s, true).plan.kind).toBe('skip')
  })
  it('sends only the chat that changed, to a phone that understands it', () => {
    const next = list(10)
    next[3] = chat('c3', { live: true, preview: 'working' })
    const { plan } = planChats(baseOf(list(10), s), next, s, true)
    expect(plan).toEqual({ kind: 'delta', changed: [next[3]] })
  })
  it('sends the whole list to a phone that does not understand it', () => {
    const next = list(10)
    next[3] = chat('c3', { live: true })
    expect(planChats(baseOf(list(10), s), next, s, false).plan.kind).toBe('full')
  })
  it('sends the whole list when a chat is added, removed or moved', () => {
    const base = baseOf(list(10), s)
    expect(planChats(base, [...list(10), chat('new')], s, true).plan.kind).toBe('full')
    expect(planChats(base, list(9), s, true).plan.kind).toBe('full')
    const moved = list(10)
    ;[moved[0], moved[1]] = [moved[1], moved[0]]
    expect(planChats(base, moved, s, true).plan.kind).toBe('full')
  })
  it('sends the whole list when most of it changed', () => {
    const next = list(10).map((c) => ({ ...c, live: true }))
    expect(planChats(baseOf(list(10), s), next, s, true).plan.kind).toBe('full')
  })
  it('the next base is the list just planned, so a second change is a delta from it', () => {
    const a = list(10)
    const b = list(10)
    b[1] = chat('c1', { live: true })
    const first = planChats(baseOf(a, s), b, s, true)
    const c = list(10)
    c[1] = chat('c1', { live: true })
    c[2] = chat('c2', { live: true })
    const second = planChats(first.next, c, s, true)
    expect(second.plan).toEqual({ kind: 'delta', changed: [c[2]] })
  })

  it('tells the phone when the chats are the same but a split changed', () => {
    const base = baseOf(list(4), s)
    expect(planChats(base, list(4), s, true, true).plan).toEqual({ kind: 'delta', changed: [] })
    // A phone that does not know the delta gets the list it has.
    expect(planChats(base, list(4), s, false, true).plan.kind).toBe('full')
  })
})
