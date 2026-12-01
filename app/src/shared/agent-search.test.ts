import { describe, expect, it } from 'vitest'
import { agentMatch, orderAgents, type ConductorSession } from './conductor'

// The WePush list of 2026-12-01 (titles and numbers as in the person's screenshot), plus an agent
// whose own number is 299, so "299" has two candidates.
const agent = (chatId: string, ticket: number, title: string, summary = ''): ConductorSession =>
  ({ chatId, ticket, title, summary, status: 'idle', updatedAt: 1000 + ticket }) as ConductorSession
const list = [
  agent('xss', 145, 'Android XSS fix Play review', 'Google Play review of 8.2.16, carries WD-428'),
  agent('latency', 142, 'WD-299 Backend latency fix', 'A full day of CPU data on Ingenia test'),
  agent('payin', 139, 'WD-429 Order payin ownership fix'),
  agent('caption', 126, 'WD-368 Separate creation/caption feedback'),
  agent('videos', 121, 'WD-255 Reference videos'),
  agent('billing', 119, 'WD-375 Billing address per team'),
  agent('discovery', 109, 'WD-79 Creators discovery'),
  agent('down', 103, 'Downpayment flow'),
  agent('n299', 299, 'Payout export')
]
const ids = (q: string): string[] => orderAgents(list, 'active', q).map((s) => s.chatId)

describe('search agents by number and ticket key (2026-12-01: "i should be able to search by the number")', () => {
  it('finds an agent by its number, with or without #', () => {
    expect(ids('142')[0]).toBe('latency')
    expect(ids('#142')[0]).toBe('latency')
    expect(ids('#103')).toEqual(['down'])
  })
  it('finds it by its ticket key however it is typed', () => {
    for (const q of ['WD-299', 'wd-299', 'wd299', 'WD 299', ' wd-299 ']) expect(ids(q)[0]).toBe('latency')
    expect(ids('WD-79')[0]).toBe('discovery')
  })
  it("ranks an exact number first, then a key's number", () => {
    // #299 is its own number; WD-299 is a key ending in 299.
    expect(ids('299').slice(0, 2)).toEqual(['n299', 'latency'])
  })
  it('an exact id outranks a title or summary that only mentions it', () => {
    // #145's summary mentions WD-428; nobody is WD-428, so that is a text match only.
    expect(agentMatch(list[0], 'WD-428')).toBe(1)
    expect(ids('WD-429')[0]).toBe('payin')
  })
  it('a key prefix narrows to those tickets, a number prefix to those numbers', () => {
    expect(ids('wd-2')).toEqual(expect.arrayContaining(['latency', 'videos']))
    expect(ids('wd-2')).not.toContain('down')
    expect(ids('#14').sort()).toEqual(['latency', 'xss'])
  })
  it('still finds by words, after the id hits', () => {
    expect(ids('billing')).toEqual(['billing'])
    expect(ids('payment')).toEqual(['down'])
  })
  it('a plain word is never mistaken for an id', () => {
    expect(agentMatch(list[7], 'wd')).toBe(0)
    expect(agentMatch(list[1], 'latency')).toBe(1)
  })
})
