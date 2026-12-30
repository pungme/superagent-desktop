import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startWithModelRecovery, type SessionStarter } from './model-recovery'
import type { AgentBackend, SessionHost } from './agent-backend'
import { TranscriptProjector } from './transcript'

/**
 * A refused sign-in is not a failure to try again: agent.ts renews it, moves the chat to another
 * account or shows Sign in, and it can only do that when the refusal reaches it. From 2026-12-20 the
 * retries here kept it: the same account was asked ten times, then the chat paused.
 */
let proxy: AgentBackend
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  proxy.kill()
  vi.useRealTimers()
})

function setup(): {
  hosts: SessionHost[]
  events: Record<string, unknown>[]
  exit: ReturnType<typeof vi.fn>
} {
  const hosts: SessionHost[] = []
  const events: Record<string, unknown>[] = []
  const exit = vi.fn()
  const start: SessionStarter = (_opts, _ctx, host) => {
    hosts.push(host)
    host.ready({
      send: () => true,
      interrupt: () => undefined,
      hardInterrupt: async () => true,
      kill: () => undefined,
      writable: true
    } as AgentBackend)
  }
  startWithModelRecovery(start, { provider: 'claude' }, { env: {} }, {
    ready: (b) => (proxy = b),
    event: (e) => events.push(e),
    exit,
    stderr: () => undefined,
    resumeLost: () => undefined,
    limit: () => undefined
  } as SessionHost)
  proxy.send('show me how it looks', [], [])
  return { hosts, events, exit }
}
const REFUSED =
  'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again'
const failed = (result: string): Record<string, unknown> => ({
  type: 'result',
  subtype: 'success',
  is_error: true,
  result
})

it('hands a refused sign-in on at once, and starts nothing itself', async () => {
  const r = setup()
  r.hosts[0].event(failed(REFUSED))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(r.hosts).toHaveLength(1)
  expect(r.events).toEqual([failed(REFUSED)])
})

it('hands on a CLI that gave up at start because of it', async () => {
  const r = setup()
  r.hosts[0].exit(1, REFUSED)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(r.hosts).toHaveLength(1)
  expect(r.exit).toHaveBeenCalledExactlyOnceWith(1, REFUSED)
})

it.each([
  ['killed before it began', 137, false],
  ['ended at work', 1, true]
])('still retries a process %s whose last line is a 401 of something else', async (_name, code, began) => {
  const r = setup()
  if (began) r.hosts[0].event({ type: 'system', subtype: 'init', session_id: 's1' })
  r.hosts[0].exit(code as number, 'MCP server "linear" failed: 401 Unauthorized')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(r.hosts).toHaveLength(2)
  expect(r.exit).not.toHaveBeenCalled()
})

it('still tries again when the sign-in only failed because the Mac was offline', async () => {
  const r = setup()
  r.hosts[0].event(failed('Failed to authenticate. API Error: getaddrinfo ENOTFOUND api.anthropic.com'))
  await vi.advanceTimersByTimeAsync(0)
  expect(r.events.some((e) => e.subtype === 'model_recovery' && e.offline === true)).toBe(true)
  expect(r.events.some((e) => e.type === 'result')).toBe(false)
})

it('says that it gave up when the retries run out, so the watchdog can carry the agent on', async () => {
  const r = setup()
  for (let i = 0; i < 11; i++) {
    r.hosts[i].event(failed('API Error: 500 Internal server error'))
    await vi.advanceTimersByTimeAsync(31_000)
  }
  expect(r.hosts).toHaveLength(11)
  const end = r.events.filter((e) => e.type === 'result')
  expect(end).toHaveLength(1)
  expect(new TranscriptProjector().project(end[0]).persist).toEqual([
    expect.objectContaining({ kind: 'turn_end', ok: true, paused: true })
  ])
})
