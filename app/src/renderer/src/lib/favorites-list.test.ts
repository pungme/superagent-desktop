import { describe, it, expect } from 'vitest'
import { favoriteChats } from './favorites-list'
import type { Chat } from '../../../preload'

const chat = (id: string, workspaceId: string, extra: Partial<Chat> = {}): Chat =>
  ({ id, workspaceId, title: id, favorite: 1, favoriteAt: 1, ...extra }) as unknown as Chat

describe('favoriteChats', () => {
  const all = {
    'p-here': [chat('here', 'p-here', { favoriteAt: 2 }), chat('plain', 'p-here', { favorite: 0 })],
    __desktop_chat__: [chat('loose', '__desktop_chat__')],
    'p-other': [chat('other', 'p-other', { favoriteAt: 9 })]
  }

  it("leaves out a project of another workspace, parked or not", () => {
    expect(favoriteChats(all, ['p-here']).map((c) => c.id)).toEqual(['here', 'loose'])
  })

  it('a new empty workspace lists no project chat at all (only the no-project row)', () => {
    expect(favoriteChats(all, []).map((c) => c.id)).toEqual(['loose'])
  })

  it('switching back shows that workspace only', () => {
    expect(favoriteChats(all, ['p-other']).map((c) => c.id)).toEqual(['other', 'loose'])
  })

  it('pinned, sub-agents and incognito stay out', () => {
    const l = { w: [chat('a', 'w', { pinned: 1 }), chat('b', 'w', { conductorParentId: 'x' }), chat('c', 'w', { incognito: 1 })] }
    expect(favoriteChats(l as never, ['w'])).toEqual([])
  })

  it('archived chats stay out', () => {
    const l = { w: [chat('a', 'w', { archivedAt: 3 }), chat('b', 'w')] }
    expect(favoriteChats(l as never, ['w']).map((c) => c.id)).toEqual(['b'])
  })
})
