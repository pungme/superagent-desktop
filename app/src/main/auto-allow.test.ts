import { describe, expect, it, vi } from 'vitest'
vi.mock('./store', () => ({
  getChatIdBySession: (id: string) => (id === 'provider-session' ? 'chat-1' : undefined)
}))
vi.mock('./util', () => ({ broadcastToWindows: vi.fn() }))
import { broadcastToWindows } from './util'
import { AutoAllow } from './auto-allow'
import { AUTO_ALLOW_KEEP_KEY, autoAllowFloor, autoAllowLine } from '../shared/auto-allow'
import {
  autoAllowOpenGates,
  requestApproval,
  requestLoginApproval,
  setAutoAllowProbe
} from './hooks'

const memKv = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init))
  return {
    get: (k: string) => m.get(k) ?? null,
    set: (k: string, v: string) => void m.set(k, v),
    m
  }
}

describe('the switch', () => {
  it('is off at start, on until restart, and kept only when the person chose Keep on', () => {
    const kv = memKv()
    const a = new AutoAllow(kv)
    expect(a.isOn('ws')).toBe(false)
    a.set('ws', true)
    expect(a.state('ws')).toEqual({ on: true, keep: false })
    // A restart: a fresh instance on the same kv.
    expect(new AutoAllow(kv).isOn('ws')).toBe(false)
    a.set('ws', true, true)
    expect(new AutoAllow(kv).state('ws')).toEqual({ on: true, keep: true })
    expect(new AutoAllow(kv).isOn('other')).toBe(false)
    // Turning it off drops Keep on too.
    a.set('ws', false)
    expect(JSON.parse(kv.m.get(AUTO_ALLOW_KEEP_KEY)!)).toEqual([])
    expect(new AutoAllow(kv).isOn('ws')).toBe(false)
  })
  it('starts off on a damaged kept list', () => {
    expect(new AutoAllow(memKv({ [AUTO_ALLOW_KEEP_KEY]: '{oops' })).isOn('ws')).toBe(false)
  })
})

describe('the floors', () => {
  it('never auto-allows computer use, saved logins, the phone remote, mail or Mac-only asks', () => {
    for (const t of [
      'mcp__cove-browser__computer_use',
      'mcp__cove-browser__computer_click',
      'mcp__cove-browser__sign_in',
      'mcp__cove-browser__logins_list',
      'mcp__cove-browser__mail_send',
      'mcp__phone__remote_control'
    ])
      expect(autoAllowFloor(t), t).not.toBeNull()
    expect(autoAllowFloor('Bash', { macOnly: true })).not.toBeNull()
    expect(autoAllowFloor('Bash', { login: true })).not.toBeNull()
    for (const t of ['Bash', 'Edit', 'Write', 'WebFetch', 'mcp__cove-browser__browser_click'])
      expect(autoAllowFloor(t), t).toBeNull()
  })
  it('says what it allowed in one short line', () => {
    expect(autoAllowLine('#255', 'cat server.ini and\n  grep x')).toBe(
      'Auto-allowed for #255: cat server.ini and grep x'
    )
    expect(autoAllowLine('', 'x'.repeat(200)).length).toBeLessThan(120)
  })
})

describe('the gates', () => {
  it("answers open Claude permission prompts when turned on, never Superagent's own asks", async () => {
    let on = false
    setAutoAllowProbe((q) => on && !autoAllowFloor(q.toolName, q))
    const ask = (tool: string, cli: boolean) => {
      const p = requestApproval(
        'ws',
        'chat-1',
        tool,
        'cat server.ini',
        'permission',
        undefined,
        cli
      )
      const [, payload] = vi.mocked(broadcastToWindows).mock.calls.at(-1)!
      return { p, id: (payload as { requestId: string }).requestId }
    }
    const bash = ask('Bash', true)
    const own = ask('mcp__cove-browser__mail_draft', false) // a Superagent tool's own ask
    const cu = ask('mcp__cove-browser__computer_use', true)
    const login = requestLoginApproval('ws', 'chat-1', 'Sign in to x')
    expect(autoAllowOpenGates()).toBe(0) // off: nothing
    on = true
    expect(autoAllowOpenGates()).toBe(1)
    expect(await bash.p).toBe(true)
    // The rest still wait for the person.
    let settled = false
    void Promise.race([own.p, cu.p, login]).then(() => (settled = true))
    await new Promise((r) => setTimeout(r, 10))
    expect(settled).toBe(false)
    setAutoAllowProbe(() => false)
  })
})

it('answers a new Claude permission prompt at once while on, and asks as before while off', async () => {
  let on = true
  setAutoAllowProbe((q) => on && !autoAllowFloor(q.toolName, q))
  const before = vi.mocked(broadcastToWindows).mock.calls.length
  expect(
    await requestApproval('ws', 'chat-1', 'Bash', 'cat server.ini', 'permission', undefined, true)
  ).toBe(true)
  // No card was shown for it.
  expect(vi.mocked(broadcastToWindows).mock.calls.length).toBe(before)
  // A floor still asks.
  void requestApproval(
    'ws',
    'chat-1',
    'mcp__cove-browser__sign_in',
    'x',
    'permission',
    undefined,
    true
  )
  expect(vi.mocked(broadcastToWindows).mock.calls.length).toBe(before + 1)
  on = false
  void requestApproval('ws', 'chat-1', 'Bash', 'ls', 'permission', undefined, true)
  expect(vi.mocked(broadcastToWindows).mock.calls.length).toBe(before + 2)
  setAutoAllowProbe(() => false)
})

it('knows its own lines, so the chat draws them quietly', async () => {
  const { isAutoAllowLine } = await import('../shared/auto-allow')
  expect(isAutoAllowLine(autoAllowLine('#255', 'cat server.ini'))).toBe(true)
  expect(isAutoAllowLine(autoAllowLine('', 'ls'))).toBe(true)
  expect(isAutoAllowLine('Auto-allowed is a feature we have')).toBe(false)
})

it('says plainly why a card still waits with the switch on', async () => {
  const { heldReason } = await import('../shared/auto-allow')
  expect(heldReason('guardrail', 'Bash')).toMatch(/web or email/)
  expect(heldReason('permission', 'Bash')).toBeNull()
  expect(heldReason('permission', 'mcp__cove-browser__computer_click')).toMatch(/computer use/)
  expect(heldReason('browser', 'x')).toMatch(/own question/)
})

it('says plainly why a card still waits with the switch on', async () => {
  const { heldReason } = await import('../shared/auto-allow')
  expect(heldReason('guardrail', 'Bash')).toMatch(/web or email/)
  expect(heldReason('permission', 'Bash')).toBeNull()
  expect(heldReason('permission', 'mcp__cove-browser__computer_click')).toMatch(/computer use/)
  expect(heldReason('browser', 'x')).toMatch(/own question/)
})
