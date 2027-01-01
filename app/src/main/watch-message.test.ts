import { afterEach, expect, it, vi } from 'vitest'
type Row = { id: string; workspaceId: string; archivedAt?: number; conductorClosedAt?: number; conductorParentId?: string }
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
it('a latest reply that ends in a plain question blocks (R3)', () => {
  const says = (text: string, more: TailRow[] = []): boolean => {
    state({ main: [{ kind: 'assistant', text }, ...more] })
    return watchMessageAllowed('main', 'garden')
  }
  for (const text of ['Tests pass. Shall I release it now?', 'Release it now? 🙂', '**Soll ich es jetzt veröffentlichen?**', 'Which one?\n1. Beta\n2. Stable',
    'Merge it?\n\nProgress: 3/7 steps', 'Should I delete the old branch? It has 3 commits.',
    'Ready. Say the word and I will release it.', 'Tell me if I may merge.', 'I need your go for the release.', 'Waiting on your go to release.', 'All built.\n\nNEEDS YOU: a go for the release', 'Sag mir Bescheid, dann veröffentliche ich es.'])
    expect([text, says(text)]).toEqual([text, false])
  for (const text of ['Done. The tests pass.', 'Fixed. Let me know if you need anything else.', 'Done.\n\nWAITING ON CI', 'Why did it fail? The mock was stale. Fixed.', '```sh\nwhat?\n```\nThat is the output.'])
    expect([text, says(text)]).toEqual([text, true])
  expect(says('Shall I release it now?', [{ kind: 'user', text: 'no, wait' }])).toBe(true)
  expect(says('Shall I release it now?', [{ kind: 'user', text: '[Superagent] A job ended.', source: 'superagent' }])).toBe(false)
})
it("another chat's plain question does not block, an agent's does when the Conductor is asked (R3)", () => {
  state({ worker: [{ kind: 'assistant', text: 'Shall I merge it?' }] })
  expect(watchMessageAllowed('main', 'garden')).toBe(true)
  rows.chats[1].conductorParentId = 'main'
  try {
    expect(watchMessageAllowed('main', 'garden')).toBe(false)
  } finally {
    delete rows.chats[1].conductorParentId
  }
})
