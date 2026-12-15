import { describe, it, expect } from 'vitest'
import { favoriteChats } from './favorites-list'
import type { Chat } from '../../../preload'

const chat = (id: string, workspaceId: string, extra: Partial<Chat> = {}): Chat =>
  ({ id, workspaceId, title: id, favorite: 1, favoriteAt: 1, ...extra }) as unknown as Chat

describe('favoriteChats', () => {
  const all = {
    'p-here': [chat('here', 'p-here', { favoriteAt: 2 }), chat('plain', 'p-here', { favorite: 0 })],
    desk: [chat('loose', 'desk')],
    'p-other': [chat('other', 'p-other', { favoriteAt: 9 })]
  }

  it("leaves out a parked project of another workspace", () => {
    expect(favoriteChats(all, ['p-other']).map((c) => c.id)).toEqual(['here', 'loose'])
  })

  it('switching back shows that workspace only', () => {
    expect(favoriteChats({ 'p-other': all['p-other'], 'p-here': all['p-here'] }, ['p-here']).map((c) => c.id)).toEqual(['other'])
  })

  it('pinned, sub-agents and incognito stay out', () => {
    const l = { w: [chat('a', 'w', { pinned: 1 }), chat('b', 'w', { conductorParentId: 'x' }), chat('c', 'w', { incognito: 1 })] }
    expect(favoriteChats(l as never, [])).toEqual([])
  })
})
