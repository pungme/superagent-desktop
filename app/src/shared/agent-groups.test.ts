import { describe, expect, it } from 'vitest'
import {
  applyGroupAction,
  cleanGroupName,
  describeGroups,
  findGroup,
  parseGroups,
  pruneGroups,
  type AgentGroup
} from './agent-groups'
import { orderAgents, type ConductorSession } from './conductor'

let n = 0
const id = (): string => `g${++n}`
const s = (chatId: string, over: Partial<ConductorSession> = {}): ConductorSession => ({
  chatId,
  title: chatId,
  ticket: null,
  summary: '',
  status: 'idle',
  state: 'waiting',
  updatedAt: 1,
  ...over
})

describe('applyGroupAction', () => {
  it('creates a group and moves its agents out of any other', () => {
    let g: AgentGroup[] = []
    const a = applyGroupAction(g, { kind: 'create', name: '  Waiting  on Apple ', members: ['a', 'b'] }, 'conductor', id, 10)
    expect(a.ok).toBe(true)
    g = a.groups
    expect(g[0]).toMatchObject({ name: 'Waiting on Apple', by: 'conductor', members: ['a', 'b'] })
    const b = applyGroupAction(g, { kind: 'create', name: 'iPhone', members: ['b', 'c'] }, 'person', id, 20)
    g = b.groups
    expect(g.map((x) => [x.name, x.members])).toEqual([
      ['Waiting on Apple', ['a']],
      ['iPhone', ['b', 'c']]
    ])
  })

  it('creating an existing name adds to it', () => {
    const g = applyGroupAction([], { kind: 'create', name: 'Ready to land', members: ['a'] }, 'conductor', id).groups
    const r = applyGroupAction(g, { kind: 'create', name: 'ready TO land', members: ['b'] }, 'conductor', id)
    expect(r.groups).toHaveLength(1)
    expect(r.groups[0].members).toEqual(['a', 'b'])
  })

  it("never lets the Conductor rename, delete or empty the person's group", () => {
    const g = applyGroupAction([], { kind: 'create', name: 'Mine', members: ['a', 'b'] }, 'person', id).groups
    const gid = g[0].id
    expect(applyGroupAction(g, { kind: 'delete', id: gid }, 'conductor', id).ok).toBe(false)
    expect(applyGroupAction(g, { kind: 'rename', id: gid, name: 'X' }, 'conductor', id).ok).toBe(false)
    expect(applyGroupAction(g, { kind: 'remove', members: ['a'] }, 'conductor', id).ok).toBe(false)
    expect(
      applyGroupAction(g, { kind: 'create', name: 'Other', members: ['a', 'c'] }, 'conductor', id).ok
    ).toBe(false)
    // It may add to it, and the person may do anything.
    expect(applyGroupAction(g, { kind: 'add', id: gid, members: ['c'] }, 'conductor', id).ok).toBe(true)
    expect(applyGroupAction(g, { kind: 'delete', id: gid }, 'person', id).groups).toEqual([])
  })

  it('a group emptied by a move is gone', () => {
    let g = applyGroupAction([], { kind: 'create', name: 'One', members: ['a'] }, 'person', id).groups
    g = applyGroupAction(g, { kind: 'create', name: 'Two', members: ['a'] }, 'person', id).groups
    expect(g.map((x) => x.name)).toEqual(['Two'])
    g = applyGroupAction(g, { kind: 'remove', members: ['a'] }, 'person', id).groups
    expect(g).toEqual([])
  })

  it('renames and refuses a clashing or empty name', () => {
    let g = applyGroupAction([], { kind: 'create', name: 'A', members: ['a'] }, 'person', id).groups
    g = applyGroupAction(g, { kind: 'create', name: 'B', members: ['b'] }, 'person', id).groups
    expect(applyGroupAction(g, { kind: 'rename', id: g[0].id, name: 'b' }, 'person', id).ok).toBe(false)
    expect(applyGroupAction(g, { kind: 'rename', id: g[0].id, name: '   ' }, 'person', id).ok).toBe(false)
    const r = applyGroupAction(g, { kind: 'rename', id: g[0].id, name: 'C', icon: 'release' }, 'person', id)
    expect(r.ok && r.group).toMatchObject({ name: 'C', icon: 'release' })
  })
})

describe('prune, parse, names', () => {
  it('drops gone agents, empty groups, and Conductor groups whose agents are all closed', () => {
    const g: AgentGroup[] = [
      { id: '1', name: 'Gone', by: 'person', at: 1, members: ['x'] },
      { id: '2', name: 'Closed C', by: 'conductor', at: 2, members: ['a'] },
      { id: '3', name: 'Closed P', by: 'person', at: 3, members: ['b'] },
      { id: '4', name: 'Live', by: 'conductor', at: 4, members: ['c', 'x'] }
    ]
    const out = pruneGroups(g, new Set(['a', 'b', 'c']), new Set(['a', 'b']))
    expect(out.map((x) => [x.name, x.members])).toEqual([
      ['Closed P', ['b']],
      ['Live', ['c']]
    ])
  })
  it('parses only well-formed groups', () => {
    expect(parseGroups('nope')).toEqual([])
    expect(parseGroups(JSON.stringify([{ id: 'a', name: 'x', by: 'robot', members: [] }]))).toEqual([])
    expect(parseGroups(JSON.stringify([{ id: 'a', name: 'x', by: 'person', at: 3, members: ['m', 4] }]))).toEqual([
      { id: 'a', name: 'x', by: 'person', at: 3, members: ['m'] }
    ])
  })
  it('cleans and finds names', () => {
    expect(cleanGroupName('x'.repeat(50))).toHaveLength(32)
    const g: AgentGroup[] = [{ id: 'k1', name: 'Beta.89 follow-ups', by: 'conductor', at: 1, members: ['a'] }]
    expect(findGroup(g, 'beta.89 FOLLOW-ups')?.id).toBe('k1')
    expect(findGroup(g, 'k1')?.id).toBe('k1')
  })
  it('tells Main which of its groups no longer apply', () => {
    const g: AgentGroup[] = [
      { id: '1', name: 'Mine', by: 'person', at: 1, members: ['a'] },
      { id: '2', name: 'Release', by: 'conductor', at: 2, members: ['b'] }
    ]
    const lines = describeGroups(g, (c) => `#${c}`, () => 'done')
    expect(lines[0]).toContain("the person's")
    expect(lines[1]).toContain('dissolve it')
  })
})

describe('orderAgents with groups', () => {
  const now = 1000
  const list = [
    s('w1', { state: 'working', status: 'working', updatedAt: now - 5 }),
    s('w2', { state: 'working', status: 'working', updatedAt: now - 1 }),
    s('n1', { state: 'needs-you', status: 'needs-you', updatedAt: now - 9 }),
    s('d1', { state: 'done', updatedAt: now - 2 }),
    s('wt1', { state: 'waiting', updatedAt: now - 3 }),
    s('wt2', { state: 'waiting', updatedAt: now - 4 }),
    s('c1', { state: 'closed', status: 'closed', updatedAt: now })
  ]
  const groups: AgentGroup[] = [
    { id: 'apple', name: 'Waiting on Apple', by: 'conductor', at: 1, members: ['wt2', 'd1', 'n1', 'w1'] },
    { id: 'beta', name: 'Beta', by: 'person', at: 2, members: ['wt1'] }
  ]
  it('Needs you first, then the groups (state order inside), then the states', () => {
    expect(orderAgents(list, 'active', '', undefined, groups).map((x) => x.chatId)).toEqual([
      'n1',
      'w1',
      'wt2',
      'd1',
      'wt1',
      'w2'
    ])
  })
  it('without groups the order is unchanged', () => {
    expect(orderAgents(list, 'active').map((x) => x.chatId)).toEqual(['n1', 'w2', 'w1', 'wt1', 'wt2', 'd1'])
  })
  it('a state filter keeps its agents and still groups them', () => {
    expect(orderAgents(list, 'waiting', '', undefined, groups).map((x) => x.chatId)).toEqual(['wt2', 'wt1'])
    expect(orderAgents(list, 'closed', '', undefined, groups).map((x) => x.chatId)).toEqual(['c1'])
  })
  it('a search still ranks by match first', () => {
    const r = orderAgents(list, 'active', 'w2', undefined, groups).map((x) => x.chatId)
    expect(r[0]).toBe('w2')
  })
})
