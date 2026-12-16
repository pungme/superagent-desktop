import { describe, it, expect } from 'vitest'
import { defaultChat } from './default-chat'

describe('defaultChat', () => {
  it('is the newest chat of the project itself, not a Conductor worker or a closed agent', () => {
    expect(
      defaultChat([
        { id: 'old' },
        { id: 'main' },
        { id: 'w1', conductorParentId: 'main' },
        { id: 'w2', conductorParentId: 'main', conductorClosedAt: 5 }
      ])
    ).toBe('main')
  })
  it('a project with a Conductor shows its Main, even when a plain chat is newer', () => {
    expect(
      defaultChat([
        { id: 'main' },
        { id: 'w1', conductorParentId: 'main' },
        { id: 'plain' },
        { id: 'w2', conductorParentId: 'main' }
      ])
    ).toBe('main')
  })
  it('never the first of the list', () => {
    expect(defaultChat([{ id: 'a' }, { id: 'b' }, { id: 'c' }])).toBe('c')
  })
  it('a project of nothing but workers takes the newest of them, an empty one nothing', () => {
    expect(
      defaultChat([
        { id: 'w1', conductorParentId: 'm' },
        { id: 'w2', conductorParentId: 'm' }
      ])
    ).toBe('w2')
    expect(defaultChat([])).toBeNull()
  })
  it('never lands on an archived chat while another is there', () => {
    expect(defaultChat([{ id: 'a' }, { id: 'b', archivedAt: 5 }])).toBe('a')
    expect(
      defaultChat([{ id: 'w', conductorParentId: 'm' }, { id: 'x' }, { id: 'y', archivedAt: 1 }])
    ).toBe('x')
    // All archived: the project still opens on its newest.
    expect(defaultChat([{ id: 'a', archivedAt: 1 }, { id: 'b', archivedAt: 2 }])).toBe('b')
  })
})
