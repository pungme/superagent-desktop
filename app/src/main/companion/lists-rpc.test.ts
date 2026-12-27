import { beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({
  kv: {} as Record<string, string>,
  sent: [] as [string, unknown][],
  did: [] as unknown[][],
  busy: false as boolean | string,
  chats: [] as { id: string; cwd: string; title?: string }[],
  lookup: undefined as undefined | ((path: string) => { title: string | null } | undefined),
  why: undefined as string | undefined
}))

vi.mock('../store', () => ({
  DESKTOP_GROUP_ID: 'hidden',
  DESKTOP_WORKSPACE_ID: '__desktop_chat__',
  archiveProject: (...a: unknown[]) => s.did.push(['archive', ...a]),
  clearChat: (id: string) => s.did.push(['clear', id]),
  getChat: (id: string) =>
    ({
      plain: { id, workspaceId: 'w1', title: 'Plain', cwd: null },
      own: { id, workspaceId: 'w1', title: 'Own', cwd: '/p/.worktrees/wt-a' },
      other: { id, workspaceId: 'w2', title: 'Other', cwd: null },
      secret: { id, workspaceId: 'w1', title: 'Secret', cwd: null, incognito: 1 }
    })[id],
  getDb: () => ({
    prepare: () => ({ all: () => ['g1', 'hidden', 'g2'].map((id) => ({ id })) })
  }),
  getFullTree: () => [
    { id: 'g1', workspaces: [{ id: 'w1' }, { id: 'w2' }, { id: 'w3' }] },
    { id: 'g2', workspaces: [] }
  ],
  getWorkspace: (id: string) => (/^w\d$/.test(id) ? { id, path: '/p' } : undefined),
  isIncognitoChat: (id: string) => id === 'secret',
  kvGet: (k: string) => s.kv[k] ?? null,
  kvSet: (k: string, v: string) => (s.kv[k] = v),
  listAllChats: () => s.chats,
  moveGroupTo: (...a: unknown[]) => s.did.push(['group', ...a]),
  moveWorkspaceToGroup: (...a: unknown[]) => s.did.push(['project', ...a])
}))
vi.mock('../files', () => ({ gitAheadBehind: async () => null, gitBranch: () => null }))
vi.mock('../agent', () => ({
  agentPidsOf: () => [],
  findSessionByChat: () => ({ id: 'agent' }),
  stopAgent: (id: string) => s.did.push(['stop', id])
}))
vi.mock('../util', () => ({
  broadcastToWindows: (c: string, p: unknown) => s.sent.push([c, p])
}))
vi.mock('../chat-actions', () => ({
  archiveProjectChecked: (id: string) => {
    if (!s.why) s.did.push(['archive', id, true])
    return { why: s.why }
  }
}))
vi.mock('./index', () => ({ pushChats: () => {}, pushTree: () => {} }))
vi.mock('./log', () => ({
  isGenerating: (id: string) => s.busy === true || s.busy === id,
  turnStopped: (id: string) => s.did.push(['idle', id])
}))
vi.mock('./reaper', () => ({ backgroundOfChat: () => 0, subAgentsOfChat: () => 0 }))
vi.mock('./chat-changes', () => ({
  chatChanges: async () => ({ state: 'changes', rev: 'r' }),
  keepChanges: async (...a: unknown[]) => (s.did.push(['keep', ...a]), { kept: true }),
  throwChanges: async (...a: unknown[]) => (s.did.push(['throw', ...a]), { thrown: true }),
  branchLoss: async (_r: string, _b: string, chatIn: typeof s.lookup) => (
    (s.lookup = chatIn),
    null
  ),
  deleteBranch: async () => ({ thrown: true }),
  mergeBranch: async () => ({ kept: true })
}))

import { listsRpc, placeBefore } from './lists-rpc'

const splits = (): { id: string; tiles: { chat: string }[] }[] =>
  JSON.parse(s.kv['cove.splits'] ?? '[]')

beforeEach(() => {
  s.kv = {}
  s.sent = []
  s.did = []
  s.busy = false
  s.chats = []
  s.why = undefined
})

describe('order', () => {
  it('counts the place without the one that moves', () => {
    expect(placeBefore(['a', 'b', 'c'], 'a', 'c')).toBe(1)
    expect(placeBefore(['a', 'b', 'c'], 'c', 'a')).toBe(0)
    expect(placeBefore(['a', 'b', 'c'], 'a', null)).toBe(2)
    expect(placeBefore(['a', 'b'], 'new', 'b')).toBe(1)
    expect(placeBefore(['a', 'b'], 'a', 'gone')).toBeNull()
  })
  it('moves a project within its group and into another, and a group past the hidden one', async () => {
    await listsRpc('lists.moveProject', { workspaceId: 'w3', groupId: 'g1', before: 'w1' })
    await listsRpc('lists.moveProject', { workspaceId: 'w3', groupId: 'g2', before: null })
    await listsRpc('lists.moveGroup', { groupId: 'g2', before: 'g1' })
    expect(s.did).toEqual([
      ['project', 'w3', 'g1', 0],
      ['project', 'w3', 'g2', 0],
      ['group', 'g2', 0]
    ])
  })
  it('a place that is gone moves nothing', async () => {
    const r = await listsRpc('lists.moveProject', {
      workspaceId: 'w3',
      groupId: 'g1',
      before: 'w9'
    })
    expect(r).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(s.did).toEqual([])
  })
})

describe('archive a project', () => {
  it('says why not while something in it runs', async () => {
    s.why = 'Its agent is working.'
    expect(await listsRpc('lists.archiveProject', { workspaceId: 'w1', archived: true })).toEqual({
      ok: false,
      error: { code: 'unavailable', message: 'Its agent is working.' }
    })
    expect(s.did).toEqual([])
  })
  it('archives and brings back', async () => {
    await listsRpc('lists.archiveProject', { workspaceId: 'w1', archived: true })
    await listsRpc('lists.archiveProject', { workspaceId: 'w1', archived: false })
    expect(s.did).toEqual([
      ['archive', 'w1', true],
      ['archive', 'w1', false]
    ])
  })
})

describe('keep and throw away', () => {
  it('neither runs while the chat works', async () => {
    s.busy = true
    expect(await listsRpc('lists.changes', { chatId: 'own' })).toMatchObject({
      result: { working: true }
    })
    expect(await listsRpc('lists.keepChanges', { chatId: 'own' })).toMatchObject({
      result: { kept: false }
    })
    expect(await listsRpc('lists.throwChanges', { chatId: 'own', rev: 'r' })).toMatchObject({
      result: { thrown: false }
    })
    expect(s.did).toEqual([])
  })
  it('neither runs when another chat is in the same copy, idle or not', async () => {
    s.chats = [{ id: 'beside', cwd: '/p/.worktrees/wt-a/web', title: 'Beside' }]
    for (const busy of ['beside', false] as const) {
      s.busy = busy
      expect(await listsRpc('lists.keepChanges', { chatId: 'own' })).toMatchObject({
        result: { kept: false, why: expect.stringContaining('“Beside”') }
      })
      expect(await listsRpc('lists.throwChanges', { chatId: 'own', rev: 'r' })).toMatchObject({
        result: { thrown: false }
      })
    }
    expect(s.did).toEqual([])
  })
  it("never on the project's own folder", async () => {
    expect(await listsRpc('lists.changes', { chatId: 'plain' })).toMatchObject({
      result: { state: 'none' }
    })
    await listsRpc('lists.keepChanges', { chatId: 'plain' })
    await listsRpc('lists.throwChanges', { chatId: 'plain', rev: 'r' })
    expect(s.did).toEqual([])
  })
  it('throws away only with the rev that was shown', async () => {
    expect(await listsRpc('lists.throwChanges', { chatId: 'own' })).toMatchObject({
      error: { code: 'bad-params' }
    })
    await listsRpc('lists.throwChanges', { chatId: 'own', rev: 'r' })
    expect(s.did).toEqual([['throw', 'own', '/p/.worktrees/wt-a', 'r']])
  })
})

it('a branch folder is matched to the chat that works in, above or below it', async () => {
  s.chats = [
    { id: 'x', cwd: '/p', title: 'In the project' },
    { id: 'y', cwd: '/p/.worktrees/set/', title: 'Whole set' }
  ]
  await listsRpc('lists.branchInfo', { workspaceId: 'w1', branch: 'b' })
  expect(s.lookup!('/p/.worktrees/set/web')).toEqual({ title: 'Whole set' })
  expect(s.lookup!('/p/.worktrees/set-2')).toBeUndefined()
})

it('clearing a chat stops its agent first, ends its turn and tells the window', async () => {
  await listsRpc('lists.clearChat', { chatId: 'plain' })
  expect(s.did).toEqual([
    ['stop', 'agent'],
    ['clear', 'plain'],
    ['idle', 'plain']
  ])
  expect(s.sent[0]).toEqual(['chat:cleared', { chatId: 'plain', workspaceId: 'w1' }])
})

describe('splits', () => {
  it('makes one, changes it, takes it apart; the window hears each', async () => {
    const r = await listsRpc('lists.saveSplit', { chatIds: ['plain', 'other', 'plain'] })
    const { id } = (r as { result: { id: string } }).result
    expect(splits()).toMatchObject([
      {
        id,
        tiles: [
          { ws: 'w1', chat: 'plain' },
          { ws: 'w2', chat: 'other' }
        ],
        orient: 'row'
      }
    ])
    await listsRpc('lists.saveSplit', { id, chatIds: ['own', 'other'] })
    expect(splits().map((x) => x.tiles.map((t) => t.chat))).toEqual([['own', 'other']])
    await listsRpc('lists.removeSplit', { id })
    expect(splits()).toEqual([])
    expect(s.sent.map((x) => x[0])).toEqual(Array(3).fill('splits:changed'))
  })
  it('one taken apart on the Mac is not made again', async () => {
    expect(
      await listsRpc('lists.saveSplit', { id: 'split-x', chatIds: ['plain', 'other'] })
    ).toEqual({ ok: true, result: { gone: true } })
    expect(splits()).toEqual([])
  })
  it('a window opened on the Mac meanwhile stays, and the phone is told', async () => {
    const made = await listsRpc('lists.saveSplit', { chatIds: ['plain', 'other'] })
    const { id } = (made as { result: { id: string } }).result
    const list = splits()
    list[0].tiles.push({ ws: 'w1', chat: 'mac' } as never)
    s.kv['cove.splits'] = JSON.stringify(list)
    expect(
      await listsRpc('lists.saveSplit', { id, chatIds: ['plain', 'own'], was: ['plain', 'other'] })
    ).toEqual({ ok: true, result: { id, chatIds: ['plain', 'own', 'mac'] } })
    expect(splits()[0].tiles.map((t) => t.chat)).toEqual(['plain', 'own', 'mac'])
    await listsRpc('lists.removeSplit', { id, was: ['plain', 'own'] })
    expect(splits()).toHaveLength(1)
    await listsRpc('lists.removeSplit', { id, was: ['plain', 'own', 'mac'] })
    expect(splits()).toEqual([])
  })
  it('never holds an incognito chat', async () => {
    expect(await listsRpc('lists.saveSplit', { chatIds: ['plain', 'secret'] })).toMatchObject({
      ok: false
    })
  })
})
