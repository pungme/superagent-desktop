import { expect, it, vi } from 'vitest'
vi.mock('./store', () => ({
  getChatIdBySession: (id: string) => (id === 'provider-session' ? 'chat-1' : undefined)
}))
vi.mock('./util', () => ({ broadcastToWindows: vi.fn() }))
import { broadcastToWindows } from './util'
import {
  gateIsLogin,
  gateIsMacOnly,
  onPhoneAllowedMac,
  requestApproval,
  requestLoginApproval,
  resolveGate
} from './hooks'
import { clearTurn, gateDecision, markTainted } from './guardrail'

it('shows an approval under the chat while retaining trust under the provider session', async () => {
  markTainted('provider-session')
  const pending = requestApproval(
    'ws',
    'provider-session',
    'mcp__cove-browser__mail_draft',
    'Save draft'
  )
  const [, payload] = vi.mocked(broadcastToWindows).mock.calls.at(-1)!
  expect(payload).toMatchObject({ sessionId: 'chat-1', toolName: 'mcp__cove-browser__mail_draft' })
  expect(resolveGate((payload as { requestId: string }).requestId, true, true, 'desktop')).toBe(
    true
  )
  expect(await pending).toBe(true)
  expect(gateDecision('provider-session', 'Bash')).toBe('allow')
  clearTurn('provider-session')
})
it('preserves callers already using a chat id, and returns denial', async () => {
  const pending = requestApproval('ws', 'chat-1', 'Bash', 'command', 'permission')
  const [, payload] = vi.mocked(broadcastToWindows).mock.calls.at(-1)!
  expect(payload).toMatchObject({ sessionId: 'chat-1' })
  resolveGate((payload as { requestId: string }).requestId, false, false, 'desktop')
  expect(await pending).toBe(false)
})
it('takes a yes to using the Mac from the Mac, or from a phone that checked Face ID, while a no can come from anywhere', async () => {
  const ask = (): { pending: Promise<boolean>; id: string } => {
    const pending = requestApproval(
      'ws',
      'chat-1',
      'mcp__cove-browser__computer_use',
      'Use this Mac',
      'permission'
    )
    const [, payload] = vi.mocked(broadcastToWindows).mock.calls.at(-1)!
    return { pending, id: (payload as { requestId: string }).requestId }
  }
  // A yes from the phone is not taken, and the request is still waiting.
  const a = ask()
  expect(gateIsMacOnly(a.id)).toBe(true)
  expect(resolveGate(a.id, true, false, 'ios')).toBe(false)
  expect(gateIsMacOnly(a.id)).toBe(true)
  expect(resolveGate(a.id, true, false, 'desktop')).toBe(true)
  expect(await a.pending).toBe(true)

  // A phone that ran Face ID for this one may say yes, and it is told to the Mac
  // (a notification), but it cannot wave the rest of the turn through.
  const told = vi.fn()
  onPhoneAllowedMac(told)
  const f = ask()
  expect(resolveGate(f.id, true, true, 'ios', true)).toBe(true)
  expect(await f.pending).toBe(true)
  expect(told).toHaveBeenCalledTimes(1)
  // A phone's no needs nothing, and tells nobody.
  const n = ask()
  expect(resolveGate(n.id, false, false, 'ios', true)).toBe(true)
  expect(told).toHaveBeenCalledTimes(1)

  // A no is always safe to take, from anywhere.
  const b = ask()
  expect(resolveGate(b.id, false, false, 'ios')).toBe(true)
  expect(await b.pending).toBe(false)

  // Other requests are the phone's to answer as before.
  const pending = requestApproval('ws', 'chat-1', 'Bash', 'ls', 'permission')
  const [, payload] = vi.mocked(broadcastToWindows).mock.calls.at(-1)!
  const id = (payload as { requestId: string }).requestId
  expect(gateIsMacOnly(id)).toBe(false)
  expect(resolveGate(id, true, false, 'ios')).toBe(true)
  expect(await pending).toBe(true)
})
it("asks to use the user's browser on the phone too, and an unanswered card is a no after two minutes", async () => {
  vi.useFakeTimers()
  try {
    const { hookBus } = await import('./hooks')
    const seen: { kind?: string; expiresAt: number }[] = []
    const onApproval = (a: { kind?: string; expiresAt: number }): number => seen.push(a)
    hookBus.on('approval', onApproval)
    const t0 = Date.now()
    const yes = requestApproval('ws', 'chat-1', 'Brave', 'this site needs your logins.', 'browser')
    const [, payload] = vi.mocked(broadcastToWindows).mock.calls.at(-1)!
    expect(payload).toMatchObject({ kind: 'browser', toolName: 'Brave' })
    // The phone may answer it: it is not a Mac-only request.
    expect(gateIsMacOnly((payload as { requestId: string }).requestId)).toBe(false)
    expect(seen.at(-1)).toMatchObject({ kind: 'browser', expiresAt: t0 + 120_000 })
    expect(resolveGate((payload as { requestId: string }).requestId, true, false, 'ios')).toBe(true)
    expect(await yes).toBe(true)

    const unanswered = requestApproval('ws', 'chat-1', 'Brave', 'x.', 'browser')
    await vi.advanceTimersByTimeAsync(119_000)
    let settled = false
    void unanswered.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await unanswered).toBe(false)
    hookBus.off('approval', onApproval)
  } finally {
    vi.useRealTimers()
  }
})

it("a saved login's ask is answered at the Mac only: the phone can neither allow it, with Face ID or not, nor deny it", async () => {
  const pending = requestLoginApproval('ws', 'chat-1', 'Sign in to acme.test with “Acme”')
  const [, payload] = vi.mocked(broadcastToWindows).mock.calls.at(-1)!
  const id = (payload as { requestId: string }).requestId
  expect(gateIsLogin(id)).toBe(true)
  expect(resolveGate(id, true, true, 'ios', true)).toBe(false)
  expect(resolveGate(id, false, false, 'ios')).toBe(false)
  expect(resolveGate(id, true, false, 'desktop')).toBe(true)
  expect(await pending).toBe('once')
})

it('a card raised inside one of our tool calls gives up before the CLI aborts the call (300 s) and says it expired', async () => {
  vi.useFakeTimers()
  try {
    const { requestApprovalOutcome, TOOL_WAIT_MS, insideToolCall } = await import('./hooks')
    expect(TOOL_WAIT_MS).toBeLessThan(300_000)
    expect(insideToolCall('mcp__cove-browser__app_send_message', 'permission', false)).toBe(true)
    expect(insideToolCall('browser', 'handoff', false)).toBe(true)
    // Claude Code's own permission prompt and other agents' asks keep the long wait.
    expect(insideToolCall('Bash', 'permission', true)).toBe(false)
    expect(insideToolCall('shell', 'permission', false)).toBe(false)
    const pending = requestApprovalOutcome('ws', 'chat-1', 'mcp__cove-browser__app_send_message', 'Send', 'permission')
    await vi.advanceTimersByTimeAsync(TOOL_WAIT_MS - 1000)
    let done: string | null = null
    void pending.then((o) => (done = o))
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBeNull()
    await vi.advanceTimersByTimeAsync(2000)
    expect(await pending).toBe('expired')
    // A plain no stays a no.
    const no = requestApprovalOutcome('ws', 'chat-1', 'mcp__cove-browser__app_send_message', 'Send', 'permission')
    const [, payload] = vi.mocked(broadcastToWindows).mock.calls.at(-1)!
    resolveGate((payload as { requestId: string }).requestId, false, false, 'desktop')
    expect(await no).toBe('no')
  } finally {
    vi.useRealTimers()
  }
})

it('cancelling an optional tool removes its permission and Needs-you source without granting it', async () => {
  vi.useFakeTimers()
  const { requestApprovalOutcome, hasPendingGate, hookBus, TOOL_WAIT_MS } = await import('./hooks')
  const ended = vi.fn()
  hookBus.on('approval-end', ended)
  const controller = new AbortController()
  try {
    const pending = requestApprovalOutcome('ws', 'chat-1', 'mcp__cove-browser__app_send_message', 'Send', 'permission', undefined, false, controller.signal)
    const [, payload] = vi.mocked(broadcastToWindows).mock.calls.at(-1)!
    const id = (payload as { requestId: string }).requestId
    expect(hasPendingGate('chat-1')).toBe(true)
    controller.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(hasPendingGate('chat-1')).toBe(false)
    expect(await pending).toBe('expired')
    expect(ended).toHaveBeenCalledExactlyOnceWith({ requestId: id, outcome: 'expired', by: 'desktop' })
    expect(resolveGate(id, true, false, 'desktop')).toBe(false)
    await vi.advanceTimersByTimeAsync(TOOL_WAIT_MS)
    expect(ended).toHaveBeenCalledTimes(1)
  } finally {
    await vi.advanceTimersByTimeAsync(TOOL_WAIT_MS)
    hookBus.off('approval-end', ended)
    vi.useRealTimers()
  }
})

it('a failed Codex turn becomes idle without a success or Needs-you notification', async () => {
  const { reportAgentLifecycle, hookBus } = await import('./hooks')
  const event = vi.fn()
  hookBus.on('event', event)
  try {
    reportAgentLifecycle('TurnFailed', 'ws', { session_id: 'provider-session' })
    expect(event).toHaveBeenCalledWith(expect.objectContaining({ event: 'TurnFailed', status: 'idle' }))
    expect(vi.mocked(broadcastToWindows).mock.calls.at(-1)).toEqual([
      'hook:event', expect.objectContaining({ event: 'TurnFailed', status: 'idle' })
    ])
  } finally {
    hookBus.off('event', event)
  }
})
