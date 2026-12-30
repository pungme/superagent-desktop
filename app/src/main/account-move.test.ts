import { beforeEach, expect, it, vi } from 'vitest'

/** A second Move must not restart an agent that carries on, nor send its message twice (#725's review, 2026-12-28). */
const h = vi.hoisted(() => ({
  busy: new Set<string>(),
  /** A message held until a reset, as agent.ts keeps it: any move ends it. */
  waits: null as number | null,
  applied: [] as { chat: string; to: string; resend: boolean; busy: boolean }[]
}))
vi.mock('./agent', () => ({
  // The last words in the chat stay the limit line until the agent says something.
  endedOnLimit: () => true,
  resumeAtFor: () => h.waits,
  applyAccountMove: (chat: string, to: string, resend: boolean, busy: boolean) =>
    ((h.waits = null), h.applied.push({ chat, to, resend, busy }), resend ? 'restarted' : 'next-turn')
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
  h.waits = null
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

it.each(['by hand', 'all at once'])('out again on the new account right after a Move: a pick %s sends, for it ends the wait for the reset', async (how) => {
  await all()
  // The new account is used up too, and so is every other: its message is held until the first reset.
  vi.advanceTimersByTime(3_000)
  h.waits = Date.now() + 3_600_000
  if (how === 'by hand') expect(await moveChatToAccount('c', 'a2', { busy: false })).toMatchObject({ ok: true, resent: true })
  else expect((await all()).moved).toHaveLength(1)
  expect(h.applied.map((a) => a.resend)).toEqual([true, true])
  // And once: the next Move finds no wait, only the old limit line.
  expect((await all()).moved).toEqual([])
  expect(h.applied).toHaveLength(2)
})

it('one that is stuck again later moves again', async () => {
  await all()
  vi.advanceTimersByTime(60_000)
  expect((await all()).moved).toHaveLength(1)
  expect(h.applied.map((a) => a.resend)).toEqual([true, true])
})
