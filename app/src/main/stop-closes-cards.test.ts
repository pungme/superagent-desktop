import { expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({ cards: [] as { requestId: string }[] }))
vi.mock('./store', () => ({ getChatIdBySession: (id: string) => (id === 'provider-session' ? 'c1' : undefined) }))
vi.mock('./util', () => ({ broadcastToWindows: (_c: string, p: { requestId?: string; preview?: string }) => { if (p?.requestId && p.preview) h.cards.push(p as never) } }))
import { closeGates, gateTools, hasPendingGate, hookBus, requestApproval, requestApprovalOutcome, resolveGate, setPhonePairedProbe } from './hooks'
import { askAgain, dropSecureAsks } from './secure-ask'
import './tool-call'

const MAIL = 'mcp__cove-browser__mail_send'
/** What index.ts does on a stop. */
const stopped = (): void => { dropSecureAsks('c1'); closeGates('c1') }

// Re-check of 30259a54, R2 (zz-card.test.ts): a stop says the question was taken back, so it has to be.
it.each([
  ['our own tool, no phone paired', MAIL, 'c1', false, false],
  ['our own tool, a phone paired', MAIL, 'c1', false, true],
  ['Claude Code\'s own permission prompt', 'Bash', 'provider-session', true, true]
] as const)('a later Allow finds nothing: %s', async (_n, tool, session, cli, phone) => {
  setPhonePairedProbe(() => phone)
  const ends: unknown[] = []
  const on = (e: unknown): void => void ends.push(e)
  hookBus.on('approval-end', on)
  const answer = requestApproval('w', session, tool, 'to someone', 'permission', undefined, cli)
  await new Promise((r) => setTimeout(r, 20))
  expect(gateTools('c1')).toEqual([tool])
  const { requestId } = h.cards.at(-1)!
  stopped()
  expect(hasPendingGate('c1')).toBe(false)
  expect(resolveGate(requestId, true, false, 'desktop')).toBe(false)
  expect(await answer).toBe(false)
  // Gone, not run out: the phone has nothing to put up again.
  expect(ends).toEqual([{ requestId, outcome: 'expired', by: 'desktop' }])
  expect(askAgain(requestId, true)).toBe('gone')
  hookBus.off('approval-end', on)
})
it('another chat\'s card stays, and nobody is said to have answered', async () => {
  setPhonePairedProbe(() => false)
  const other = requestApproval('w', 'c2', MAIL, 'to someone else', 'permission')
  const theirs = h.cards.at(-1)!.requestId
  const mine = requestApprovalOutcome('w', 'c1', MAIL, 'to someone', 'permission')
  stopped()
  expect(await mine).toBe('expired')
  expect(resolveGate(theirs, true, false, 'desktop')).toBe(true)
  expect(await other).toBe(true)
})
