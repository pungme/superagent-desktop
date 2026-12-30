import { afterEach, expect, it, vi } from 'vitest'
type Row = { id: string; workspaceId: string; archivedAt?: number; conductorClosedAt?: number }
const rows = vi.hoisted(() => ({ chats: [{ id: 'main', workspaceId: 'garden' }, { id: 'worker', workspaceId: 'garden' }] as Row[] }))
vi.mock('./store', () => ({ getChat: (id: string) => rows.chats.find(c => c.id === id), getDb: () => ({ prepare: () => ({ all: (ws: string) => rows.chats.filter(c => c.workspaceId === ws) }) }), tailChatTexts: vi.fn() }))
import { setPersonWaitDeps } from './person-wait'
import { WATCH_MESSAGE_PREFIX, isWatchMessage, watchMessageAllowed } from './watch-message'
import { isNoticeText, type TailRow } from '../shared/awaits-person'
const ask = '```ask\n{"question":"Release now?","options":[{"label":"Yes"},{"label":"No"}]}\n```'
function state(tails: Record<string, TailRow[]> = {}, permission = '') {
  setPersonWaitDeps({ tail: id => tails[id] ?? [], openApproval: id => id === permission, conductorOf: () => null, isMain: id => id === 'main' })
}
afterEach(() => setPersonWaitDeps(null))
it('includes the Conductor own question and sibling permissions', () => {
  state({ main: [{ kind: 'assistant', text: ask }] })
  expect(watchMessageAllowed('worker', 'garden')).toBe(false)
  expect(watchMessageAllowed('main', 'garden')).toBe(false)
  state({}, 'worker')
  expect(watchMessageAllowed('main', 'garden')).toBe(false)
})
it('rechecks when a question arrives and fails closed on unknown state or route', () => {
  state()
  expect(watchMessageAllowed('worker', 'garden')).toBe(true)
  state({ worker: [{ kind: 'assistant', text: 'NEEDS YOU: choose a time' }] })
  expect(watchMessageAllowed('worker', 'garden')).toBe(false)
  setPersonWaitDeps({ tail: () => { throw Error('unavailable') }, openApproval: () => false, conductorOf: () => null, isMain: () => false })
  expect(watchMessageAllowed('worker', 'garden')).toBe(false)
  expect(watchMessageAllowed('worker', 'other-project')).toBe(false)
  expect(watchMessageAllowed('removed')).toBe(false)
})
it('retains explicit non-authorization provenance for unprompted sensitive requests', () => {
  for (const action of ['release', 'deploy', 'merge', 'deletion', 'mail', 'payment']) {
    const text = WATCH_MESSAGE_PREFIX + 'Yes, ' + action
    expect(isWatchMessage(text)).toBe(true)
    expect(isNoticeText(text, 'superagent')).toBe(true)
    expect(text).toContain('never authorizes')
  }
})
it('ignores the old question of a closed or archived sibling, but not its permission nor its own chat', () => {
  rows.chats.push({ id: 'closed', workspaceId: 'garden', conductorClosedAt: 1 }, { id: 'away', workspaceId: 'garden', archivedAt: 1 })
  try {
    const old = { closed: [{ kind: 'assistant', text: ask }], away: [{ kind: 'assistant', text: ask }] }
    state(old)
    expect(watchMessageAllowed('main', 'garden')).toBe(true)
    expect(watchMessageAllowed('closed', 'garden')).toBe(false)
    state(old, 'away')
    expect(watchMessageAllowed('main', 'garden')).toBe(false)
  } finally {
    rows.chats.splice(2)
  }
})
