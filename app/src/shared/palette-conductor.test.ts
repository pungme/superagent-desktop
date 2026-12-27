import { describe, expect, it } from 'vitest'
import {
  agentScore,
  conductorLine,
  conductorScore,
  conductorSectionScore,
  CONDUCTOR_LEAD,
  needsYouAgents,
  searchAgents,
  type PaletteAgent,
  type PaletteConductor
} from './palette-conductor'

const agent = (over: Partial<PaletteAgent> & { chatId: string; title: string }): PaletteAgent => ({
  ticket: null,
  state: 'waiting',
  icon: 'feature',
  updatedAt: 1,
  ...over
})

const wepush: PaletteConductor = {
  workspaceId: 'ws-wepush',
  name: 'wepush',
  mainChatId: 'main-wepush',
  counts: { 'needs-you': 1, working: 2 },
  agents: [
    agent({
      chatId: 'a79',
      title: 'WD-79 Creators discovery',
      key: 'WD-79',
      ticket: 142,
      state: 'working',
      updatedAt: 5
    }),
    agent({
      chatId: 'a1',
      title: 'Favorites section in sidebar',
      ticket: 278,
      state: 'needs-you',
      updatedAt: 9
    }),
    agent({
      chatId: 'a2',
      title: 'Discover tab polish',
      ticket: 120,
      state: 'closed',
      updatedAt: 3
    }),
    agent({
      chatId: 'a3',
      title: 'Release desktop beta.92',
      ticket: 276,
      state: 'done',
      updatedAt: 4
    })
  ]
}
const superagent: PaletteConductor = {
  workspaceId: 'ws-sa',
  name: 'superagent',
  mainChatId: 'main-sa',
  counts: { waiting: 10 },
  agents: [
    agent({
      chatId: 'b1',
      title: 'Compact agents column',
      ticket: 279,
      state: 'needs-you',
      updatedAt: 12
    })
  ]
}

describe('⌘K agents', () => {
  it('finds "discve" (the screenshot) as the WD-79 agent, the closed one below in its own list', () => {
    const r = searchAgents([wepush, superagent], 'discve')
    expect(r.open.map((h) => h.agent.chatId)).toEqual(['a79'])
    expect(r.closed.map((h) => h.agent.chatId)).toEqual(['a2'])
  })

  it('matches the ticket key, the #number and the project name', () => {
    expect(searchAgents([wepush], 'WD-79').open[0].agent.chatId).toBe('a79')
    expect(searchAgents([wepush], 'wd79').open[0].agent.chatId).toBe('a79')
    expect(searchAgents([wepush], '#278').open[0].agent.chatId).toBe('a1')
    expect(
      searchAgents([wepush, superagent], 'superagent').open.map((h) => h.agent.chatId)
    ).toContain('b1')
  })

  it('an id beats words, a whole word in the title beats a typo; scattered letters find nothing', () => {
    const id = agentScore(wepush.agents[0], 'wepush', '142')!
    const word = agentScore(wepush.agents[0], 'wepush', 'discovery')!
    const typo = agentScore(wepush.agents[0], 'wepush', 'discvery')!
    expect(id).toBeGreaterThan(word)
    expect(word).toBeGreaterThan(typo)
    // 2026-12-03: the agents search's own fuzzy words (agent-fuzzy.ts), not any letters in order.
    expect(agentScore(wepush.agents[0], 'wepush', 'dsc')).toBeNull()
    expect(agentScore(wepush.agents[0], 'wepush', 'zzz')).toBeNull()
  })

  it('leads the empty box with every Conductor’s Needs you agents, newest first', () => {
    expect(needsYouAgents([wepush, superagent]).map((h) => h.agent.chatId)).toEqual(['b1', 'a1'])
  })

  it('stays fast with 17 projects and hundreds of agents', () => {
    const many: PaletteConductor[] = Array.from({ length: 17 }, (_, p) => ({
      workspaceId: `ws${p}`,
      name: `project ${p}`,
      mainChatId: `m${p}`,
      counts: {},
      agents: Array.from({ length: 60 }, (_, i) =>
        agent({
          chatId: `${p}-${i}`,
          title: `Agent ${i} working on discovery and release notes`,
          ticket: 100 + i,
          key: i % 3 ? undefined : `WD-${i}`
        })
      )
    }))
    const t = performance.now()
    for (const q of ['d', 'di', 'dis', 'disc', 'discve', 'WD-12', '#140']) searchAgents(many, q)
    expect(performance.now() - t).toBeLessThan(150)
  })
})

describe('⌘K Conductors', () => {
  it('matches the project name and the word conductor', () => {
    expect(conductorScore(wepush, 'wep')).not.toBeNull()
    expect(conductorScore(wepush, 'conductor')).not.toBeNull()
    expect(conductorScore(wepush, 'zzz')).toBeNull()
  })

  it('says how its agents stand, loudest first', () => {
    expect(conductorLine(wepush)).toEqual({ text: '1 needs you · 2 working', tone: 'needs-you' })
    expect(conductorLine(superagent)).toEqual({ text: '10 waiting', tone: 'quiet' })
    expect(conductorLine({ counts: {} }).text).toBe('No agents')
  })

  it('leads the sections when its name holds the query ("crew" → opencrew above "Crew United …")', () => {
    const opencrew: PaletteConductor = {
      workspaceId: 'ws-oc',
      name: 'opencrew',
      mainChatId: 'main-oc',
      counts: {},
      agents: [agent({ chatId: 'c119', title: 'Crew United Munich city check', ticket: 119 })]
    }
    const agentBest = agentScore(opencrew.agents[0], 'opencrew', 'crew')!
    expect(conductorScore(opencrew, 'crew')!).toBeLessThan(agentBest)
    expect(conductorSectionScore(opencrew, 'crew')).toBe(CONDUCTOR_LEAD)
    expect(CONDUCTOR_LEAD).toBeGreaterThan(agentBest)
    expect(conductorSectionScore(opencrew, 'conductor')).toBe(CONDUCTOR_LEAD)
    // An agent picked by its id still comes first.
    expect(agentScore(opencrew.agents[0], 'opencrew', '#119')!).toBeGreaterThan(CONDUCTOR_LEAD)
    // A typo-only match keeps its plain score; no match stays none.
    expect(conductorSectionScore(wepush, 'wepsh')).toBe(conductorScore(wepush, 'wepsh'))
    expect(conductorSectionScore(wepush, 'wepsh')!).toBeLessThan(CONDUCTOR_LEAD)
    expect(conductorSectionScore(wepush, 'zzz')).toBeNull()
  })
})
