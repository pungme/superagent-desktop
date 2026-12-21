import { describe, it, expect, vi, beforeEach } from 'vitest'

const state = vi.hoisted(() => ({
  spaces: [
    { id: 'default', name: 'Default', position: 0 },
    { id: 's2', name: 'Side Hustle', position: 1 }
  ],
  assigned: [] as [string, string][],
  moved: [] as [string, string][],
  fav: [] as [string, boolean][],
  lost: [] as string[]
}))

vi.mock('../store', () => ({
  DEFAULT_SPACE_ID: 'default',
  DESKTOP_WORKSPACE_ID: '__desktop_chat__',
  activeSpaceId: () => 's2',
  listSpaces: () => state.spaces,
  getFullTree: () => [
    {
      id: 'g',
      workspaces: [{ id: 'w1', name: 'api', path: '/tmp/none', kind: 'app', spaceId: 's2' }]
    }
  ],
  kvGet: () => null,
  getDb: () => ({}),
  getWorkspace: (id: string) => (id === 'w1' ? { id } : undefined),
  getChat: (id: string) =>
    id === 'c1'
      ? { id, workspaceId: 'w1' }
      : id === 'c2'
        ? { id, workspaceId: '__desktop_chat__' }
        : undefined,
  assignSpace: (w: string, s: string) => {
    if (!state.spaces.some((x) => x.id === s)) return false
    state.assigned.push([w, s])
    return true
  },
  moveChatToSpace: (c: string, s: string) => {
    state.moved.push([c, s])
    return true
  },
  createSpace: () => 's3',
  renameSpace: (id: string) => state.spaces.some((x) => x.id === id),
  deleteSpace: () => true
}))
vi.mock('../agent', () => ({ markContextLost: (c: string) => state.lost.push(c) }))
vi.mock('../project-icon', () => ({
  detectProjectIcon: () => null,
  iconKvKey: (id: string) => `icon:${id}`
}))
vi.mock('../favorites', () => ({
  setFavorite: (_d: unknown, c: string, on: boolean) => state.fav.push([c, on])
}))
vi.mock('../util', () => ({ broadcastToWindows: () => {} }))
vi.mock('./index', () => ({ pushChats: () => {}, pushTree: () => {} }))

import { handleSpacesRpc, listSpacesWire } from './spaces-rpc'

describe('phone workspaces rpc', () => {
  beforeEach(() => {
    state.assigned = []
    state.moved = []
    state.fav = []
    state.lost = []
  })

  it('lists spaces with an icon each and the Mac active one', () => {
    const r = listSpacesWire()
    expect(r.active).toBe('s2')
    expect(r.spaces.map((s) => s.name)).toEqual(['Default', 'Side Hustle'])
    expect(r.spaces[0].icon.kind).toBe('image') // the Superagent app icon
    expect(r.spaces[1].icon).toMatchObject({ kind: 'letters', text: 'SH' })
  })

  it('files a project and refuses an unknown workspace or project', async () => {
    expect(
      await handleSpacesRpc('spaces.assign', { workspaceId: 'w1', spaceId: 'default' })
    ).toMatchObject({ ok: true })
    expect(state.assigned).toEqual([['w1', 'default']])
    expect(
      await handleSpacesRpc('spaces.assign', { workspaceId: 'w1', spaceId: 'nope' })
    ).toMatchObject({ ok: false })
    expect(
      await handleSpacesRpc('spaces.assign', { workspaceId: 'nope', spaceId: 's2' })
    ).toMatchObject({
      ok: false,
      error: { code: 'not-found' }
    })
  })

  it('moves a chat; a project chat loses its context, a loose one does not', async () => {
    await handleSpacesRpc('chat.moveSpace', { chatId: 'c1', spaceId: 'default' })
    await handleSpacesRpc('chat.moveSpace', { chatId: 'c2', spaceId: 's2' })
    expect(state.moved).toEqual([
      ['c1', 'default'],
      ['c2', 's2']
    ])
    expect(state.lost).toEqual(['c1'])
    expect(await handleSpacesRpc('chat.moveSpace', { chatId: 'zz', spaceId: 's2' })).toMatchObject({
      ok: false
    })
  })

  it('stars and unstars', async () => {
    await handleSpacesRpc('chat.favorite', { chatId: 'c1', on: true })
    await handleSpacesRpc('chat.favorite', { chatId: 'c1', on: false })
    expect(state.fav).toEqual([
      ['c1', true],
      ['c1', false]
    ])
  })

  it('ignores a method that is not its own', async () => {
    expect(await handleSpacesRpc('chat.send', {})).toBeNull()
  })
})
