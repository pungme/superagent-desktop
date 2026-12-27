import { describe, it, expect, vi, beforeEach } from 'vitest'

const state = vi.hoisted(() => ({
  spaces: [
    { id: 'default', name: 'Default', position: 0 },
    { id: 's2', name: 'Side Hustle', position: 1 }
  ],
  assigned: [] as [string, string][],
  moved: [] as [string, string][],
  fav: [] as [string, boolean][],
  lost: [] as string[],
  kv: {} as Record<string, string>,
  resized: [] as unknown[]
}))

// A person's own project icon: a 256 px PNG of ~200 KB. The phone gets it at 96 px.
const BIG = `data:image/png;base64,${'A'.repeat(200_000)}`
vi.mock('electron', () => ({
  nativeImage: {
    createFromDataURL: (uri: string) => ({
      isEmpty: () => !uri.startsWith('data:image/png'),
      getSize: () => ({ width: 256, height: 256 }),
      resize: (o: unknown) => {
        state.resized.push(o)
        return { toPNG: () => Buffer.from('small-png') }
      },
      toPNG: () => Buffer.from(uri)
    })
  }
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
  kvGet: (k: string) => state.kv[k] ?? null,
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

  it("sends a workspace's big custom picture to the phone, made small, and follows a change", () => {
    state.kv['icon:w1'] = BIG
    const r = listSpacesWire()
    const icon = r.spaces[1].icon
    expect(icon.kind).toBe('image')
    expect(icon.kind === 'image' && icon.dataUri).toBe(
      `data:image/png;base64,${Buffer.from('small-png').toString('base64')}`
    )
    expect(state.resized).toContainEqual({ width: 96, quality: 'best' })
    // Back to no picture: letters again at once, not after the cache's minute.
    delete state.kv['icon:w1']
    expect(listSpacesWire().spaces[1].icon).toMatchObject({ kind: 'letters', text: 'SH' })
  })

  it('uses the picture the Mac already detected for a project', () => {
    state.kv['iconDetected:/tmp/none'] = JSON.stringify({
      at: 1,
      icon: { source: 'favicon', dataUri: 'data:image/png;base64,AAAA' }
    })
    expect(listSpacesWire().spaces[1].icon).toEqual({
      kind: 'image',
      dataUri: 'data:image/png;base64,AAAA'
    })
    delete state.kv['iconDetected:/tmp/none']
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
