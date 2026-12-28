import { beforeEach, expect, it, vi } from 'vitest'

/** A second Move must not restart an agent that carries on, nor send its message twice (#725's review, 2026-12-28). */
const h = vi.hoisted(() => ({
  busy: new Set<string>(),
  applied: [] as { chat: string; to: string; resend: boolean; busy: boolean }[]
}))
vi.mock('./agent', () => ({
  // The last words in the chat stay the limit line until the agent says something.
  endedOnLimit: () => true,
  resumeAtFor: () => null,
  applyAccountMove: (chat: string, to: string, resend: boolean, busy: boolean) =>
    (h.applied.push({ chat, to, resend, busy }), resend ? 'restarted' : 'next-turn')
}))
vi.mock('./accounts', () => {
  const list = [
    { id: 'a1', name: 'One', detail: '', limitedUntil: null },
    { id: 'a2', name: 'Two', detail: '', limitedUntil: null }
  ]
  return { listAccounts: () => list, accountForChat: () => list[0], pickChatAccount: () => undefined, pinChatAccount: () => undefined }
})
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./store', () => ({ getChatProvider: () => 'claude' }))
const { forgetCarryingOn, moveChatToAccount, moveLimitedChats } = await import('./account-move')
const all = (): ReturnType<typeof moveLimitedChats> => moveLimitedChats(['c'], 'a2', (id) => h.busy.has(id))

beforeEach(() => {
  h.busy.clear()
  h.applied = []
  forgetCarryingOn()
  vi.useFakeTimers()
})

it('moves a stuck agent once; a second Move leaves it alone while it starts and while it works', async () => {
  expect((await all()).moved).toHaveLength(1)
  expect((await all()).moved).toEqual([])
  h.busy.add('c')
  vi.advanceTimersByTime(60_000)
  expect((await all()).moved).toEqual([])
  expect(h.applied).toEqual([{ chat: 'c', to: 'a2', resend: true, busy: false }])
})

it('the single move of a working agent waits for its turn to end and sends nothing', async () => {
  await moveChatToAccount('c', 'a2', { busy: true })
  expect(h.applied).toEqual([{ chat: 'c', to: 'a2', resend: false, busy: true }])
})

it('a second single move right after the first does not send the message again', async () => {
  await moveChatToAccount('c', 'a2', { busy: false })
  await moveChatToAccount('c', 'a1', { busy: false })
  expect(h.applied.map((a) => [a.resend, a.busy])).toEqual([[true, false], [false, true]])
})

it('one that is stuck again later moves again', async () => {
  await all()
  vi.advanceTimersByTime(60_000)
  expect((await all()).moved).toHaveLength(1)
  expect(h.applied.map((a) => a.resend)).toEqual([true, true])
})
