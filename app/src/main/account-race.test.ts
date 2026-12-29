import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { finished, h, tools } from '../test/close-paths-project'
import {
  _resetAccountsForTests,
  accountForChat,
  addClaudeToken,
  LOGIN_ID,
  pickChatAccount,
  pickedByHand
} from './accounts'

/**
 * The person picks an account while the Conductor's move waits (#675, 2026-12-27): the real handler, mover and
 * accounts file. Picked away and back everything reads as before; it is their pick all the same.
 */
const moved = vi.hoisted(() => ({ n: 0 }))
vi.mock('./agent', () => ({
  applyAccountMove: () => (moved.n++, 'next-turn'),
  endedOnLimit: () => false,
  resumeAtFor: () => null
}))

type Res = { isError?: boolean; content: { text: string }[] }
let id: string
let work: string
let call: (a: Record<string, unknown>) => Promise<Res>
let dir: string
beforeEach(() => {
  dir = h.userData = mkdtempSync(join(tmpdir(), 'account-race-'))
  _resetAccountsForTests()
  moved.n = 0
  id = finished('accounts', () => undefined)
  work = addClaudeToken('Work', 'sk-ant-oat01-' + 'a'.repeat(90)).id
  pickChatAccount(id, LOGIN_ID.claude)
  tools.registerConductorTools(
    {
      registerTool: (n: string, _d: unknown, f: typeof call) =>
        void (n === 'conductor_update_session' && (call = f))
    } as never,
    { chatId: 'main' }
  )
})
afterEach(() => {
  _resetAccountsForTests()
  rmSync(dir, { recursive: true, force: true })
})
const at = (): string => accountForChat('claude', id).id
const move = (): Promise<Res> =>
  call({ chatId: id, reason: 'more room', changes: [{ field: 'account', value: 'Work' }] })

it('a pick made meanwhile stays, also away and back to the same one', async () => {
  for (const picks of [[work, LOGIN_ID.claude], [LOGIN_ID.claude]]) {
    const pending = move()
    for (const p of picks) pickChatAccount(id, p)
    const r = await pending
    expect(r.isError, r.content[0].text).toBe(true)
    expect([at(), pickedByHand(id), moved.n]).toEqual([LOGIN_ID.claude, true, 0])
  }
})

it('moves when nobody does, and its undo gives way to a later pick away and back', async () => {
  const r = await move()
  expect(r.content[0].text).toMatch(/→ "Work" \(change/)
  expect([at(), moved.n]).toEqual([work, 1])
  pickChatAccount(id, LOGIN_ID.claude)
  pickChatAccount(id, work)
  const undo = Number(/change (\d+)/.exec(r.content[0].text)![1])
  const u = await call({ undo, reason: 'back as it was' })
  expect(u.content[0].text).toMatch(/not undone/)
  expect([at(), moved.n]).toEqual([work, 1])
})
