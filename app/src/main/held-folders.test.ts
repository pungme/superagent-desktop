import { expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ rows: [] as unknown[], sessions: [] as { chatId?: string }[], active: new Set<string>(), broken: false }))
vi.mock('./agent', () => ({ listSessions: () => h.sessions }))
vi.mock('./agent-reclaim', () => ({ chatActive: (c: string) => h.active.has(c) }))
vi.mock('./store', () => ({
  chatCwd: (c: string) => (c === 'main' ? '/x/proj' : '/x/proj/.worktrees/wt-9'),
  getDb: () => {
    if (h.broken) throw new Error('closed')
    return { prepare: () => ({ all: () => h.rows }) }
  }
}))
const { heldNow } = await import('./held-folders')

it('holds the copies of agents not done or closed (no session needed) and the project folder of a working chat', () => {
  h.rows = [
    { id: 'a', cwd: '/x/proj/.worktrees/wt-1', s: 'waiting', c: null },
    { id: 'b', cwd: '/x/proj/.worktrees/wt-2', s: 'done', c: null },
    { id: 'c', cwd: '/x/proj/.worktrees/wt-3', s: 'waiting', c: 5 }
  ]
  h.sessions = [{ chatId: 'main' }, {}]
  expect(heldNow()).toEqual(['/x/proj/.worktrees/wt-1'])
  h.active.add('main')
  expect(heldNow()).toEqual(['/x/proj/.worktrees/wt-1', '/x/proj'])
})
it('says it does not know when the store cannot be read', () => {
  h.broken = true
  expect(heldNow()).toBeNull()
})
