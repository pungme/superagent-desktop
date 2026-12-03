import { describe, expect, it } from 'vitest'
import { agentMatch, agentSearchScore, orderAgents, type ConductorSession } from './conductor'
import { findWord, matchRanges, prepare, queryWords, wordsScore } from './agent-fuzzy'
import { agentScore, searchAgents, type PaletteConductor } from './palette-conductor'
import cases from './fixtures/agent-search.json'

// The shared fixture (iOS AgentSearchTests runs the same file): every case, under All.
type Row = { chatId: string; ticket: number; title: string; summary: string; branch?: string }
const list = (cases.agents as Row[]).map(
  (a) =>
    ({ ...a, status: 'idle', state: 'idle', updatedAt: 1000 + a.ticket }) as unknown as ConductorSession
)
const ids = (q: string): string[] => orderAgents(list, 'active', q).map((s) => s.chatId)

describe('agents search: the shared fixture (2026-12-03, "Make it fuzzy")', () => {
  for (const c of cases.cases as {
    query: string
    first?: string
    order?: string[]
    includes?: string[]
    excludes?: string[]
    none?: boolean
    why?: string
  }[])
    it(`"${c.query}"${c.why ? ` (${c.why})` : ''}`, () => {
      const got = ids(c.query)
      if (c.first) expect(got[0]).toBe(c.first)
      if (c.order) expect(got).toEqual(c.order)
      if (c.none) expect(got).toEqual([])
      for (const x of c.includes ?? []) expect(got).toContain(x)
      for (const x of c.excludes ?? []) expect(got).not.toContain(x)
    })
})

describe('agent-fuzzy', () => {
  it('splits words at separators, capitals after small letters and letters meeting digits', () => {
    const p = prepare('iPad beta.94 Cmd-K')
    expect(p.c).toBe('ipadbeta94cmdk')
    const starts = [...p.start].flatMap((v, i) => (v ? [p.c[i]] : []))
    expect(starts.join('')).toBe('ipb9ck')
  })
  it('a query word is letters and digits only', () => {
    expect(queryWords('  Cmd-K  beta.94 ')).toEqual(['cmdk', 'beta94'])
    expect(queryWords(' - ')).toEqual([])
  })
  it('one edit from 4 letters, two from 8, none below', () => {
    expect(findWord('fuzy', prepare('Fuzzy'))?.edits).toBe(1)
    expect(findWord('fzy', prepare('Fuzzy'))).toBeNull()
    expect(findWord('loggen', prepare('login'))).toBeNull()
    expect(findWord('stattistcs', prepare('Statistics'))?.edits).toBe(2)
    expect(findWord('statstics', prepare('Statistics'))?.edits).toBe(1)
  })
  it('a typo is never in the first letter or inside a word', () => {
    expect(findWord('xogin', prepare('login'))).toBeNull()
    expect(findWord('ogin', prepare('relogn'))).toBeNull()
  })
  it('negatives that must not match', () => {
    // "wepush" against unrelated titles that share a letter or two.
    for (const t of [
      'Webhooks retry',
      'Push notifications',
      'Welcome screen',
      'We publish weekly',
      'Fix login',
      'Release beta.94',
      'Statistics: project icons',
      'Downpayment flow'
    ])
      expect(wordsScore(['wepush'], [t]), t).toBe(0)
    expect(wordsScore(['ow'], ['Downpayment flow'])).toBe(0)
    expect(wordsScore(['test'], ['Tests pass'])).toBeGreaterThan(0)
    expect(wordsScore(['abcd'], ['Bacon'])).toBe(0)
  })
  it('ranks title over summary over branch, then start over inside, then exact over a typo', () => {
    const s = (q: string, f: [string, string?, string?]): number => wordsScore(queryWords(q), f)
    expect(s('login', ['Fix login'])).toBeGreaterThan(s('login', ['Relogin']))
    expect(s('login', ['Relogin'])).toBeGreaterThan(s('login', ['x', 'login screen']))
    expect(s('login', ['x', 'login screen'])).toBeGreaterThan(s('login', ['x', '', 'fix-login']))
    expect(s('split', ['Split view'])).toBeGreaterThan(s('split', ['Spilt milk']))
  })
  it('keeps the id scores exactly: 4, 3, 2, then words 1', () => {
    const a = { title: 'WD-299 Backend latency fix', ticket: 142, summary: 'carries WD-428' }
    expect(agentMatch(a, '#142')).toBe(4)
    expect(agentMatch(a, 'wd 299')).toBe(4)
    expect(agentMatch(a, '299')).toBe(3)
    expect(agentMatch(a, '#14')).toBe(2)
    expect(agentMatch(a, 'wd-2')).toBe(2)
    expect(agentMatch(a, 'WD-428')).toBe(1)
    expect(agentMatch(a, 'latncy')).toBe(1)
    expect(agentMatch(a, 'zzz')).toBe(0)
    expect(agentSearchScore(a, '299')).toBeGreaterThan(agentSearchScore(a, 'backend'))
  })
  it('marks the letters it found in the title, never the separators', () => {
    expect(matchRanges('Cmd-K shows Conductors', 'cmdk')).toEqual([
      [0, 3],
      [4, 5]
    ])
    expect(matchRanges('Fix login', 'login fix')).toEqual([
      [0, 3],
      [4, 9]
    ])
    expect(matchRanges('Statistics', 'statstics')).toEqual([[0, 10]])
    expect(matchRanges('Fix login', 'zzz')).toEqual([])
  })
})

describe('⌘K uses the same words', () => {
  const conductor: PaletteConductor = {
    workspaceId: 'w',
    name: 'wepush',
    mainChatId: 'm',
    counts: {},
    agents: (cases.agents as Row[]).map((a) => ({
      chatId: a.chatId,
      title: a.title,
      ticket: a.ticket,
      state: 'waiting',
      icon: 'feature',
      updatedAt: a.ticket
    }))
  }
  it('finds by typo, word order and without separators', () => {
    expect(searchAgents([conductor], 'statstics').open[0].agent.chatId).toBe('stats')
    expect(searchAgents([conductor], 'login fix').open[0].agent.chatId).toBe('login')
    expect(searchAgents([conductor], 'cmdk').open[0].agent.chatId).toBe('cmdk')
    expect(agentScore(conductor.agents[0], 'wepush', 'xogin')).toBeNull()
  })
})

describe('stays fast', () => {
  it('300+ agents with summaries and branches, every key of a few queries', () => {
    const words = ['login', 'statistics', 'release', 'beta', 'sidebar', 'conductor', 'payment', 'icons']
    const many = Array.from(
      { length: 400 },
      (_, i) =>
        ({
          chatId: `c${i}`,
          ticket: 100 + i,
          title: `${words[i % 8]} ${words[(i * 3) % 8]} follow-up ${i}`,
          summary: `Long report about ${words[(i * 5) % 8]} and the ${words[(i * 7) % 8]} screen, checked in light and dark`.repeat(3),
          branch: `fix-${words[i % 8]}-${i}`,
          status: i % 4 ? 'idle' : 'closed',
          updatedAt: i
        }) as unknown as ConductorSession
    )
    const queries = ['statstics icns', 'conductr', 'beta94', 'zzzz qqqq', 'wepush']
    const t = performance.now()
    for (const q of queries) for (let n = 1; n <= q.length; n++) orderAgents(many, 'active', q.slice(0, n))
    const per = (performance.now() - t) / queries.reduce((a, q) => a + q.length, 0)
    expect(per).toBeLessThan(16)
  })
})
