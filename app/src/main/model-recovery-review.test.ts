import { afterEach, expect, it, vi } from 'vitest'
import { startWithModelRecovery, setReachabilityProbe } from './model-recovery'
import { apiReachable } from './net-probe'
import type { AgentBackend, AgentStartOptions, SessionHost } from './agent-backend'

const proxies: AgentBackend[] = []
afterEach(() => { proxies.splice(0).forEach(p => p.kill()); setReachabilityProbe(apiReachable); vi.useRealTimers() })
const text = (value: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text: value }] } })
const failed = { type: 'result', is_error: true, result: 'ECONNRESET' }
function setup(provider: AgentStartOptions['provider'] = 'claude', stop?: () => Promise<boolean>) {
  vi.useFakeTimers()
  setReachabilityProbe(async () => true)
  const runs: { host: SessionHost; backend: AgentBackend; send: ReturnType<typeof vi.fn> }[] = []
  const events: Record<string, unknown>[] = []
  let proxy!: AgentBackend
  startWithModelRecovery((_o, _c, host) => {
    const send = vi.fn(() => true)
    const backend: AgentBackend = { send, writable: true, kill() {}, interrupt() {}, hardInterrupt: async () => true,
      ...(stop ? { killAndWait: stop } : {}) }
    runs.push({ host, backend, send }); host.ready(backend)
  }, { provider, resumeSessionId: 'saved' }, {}, {
    ready: b => { proxy = b }, event: e => events.push(e), stderr() {}, exit() {}, resumeLost() {}, limit() {}
  })
  proxies.push(proxy)
  return { runs, events, proxy }
}

it.each(['codex', 'antigravity'] as const)('settles steered pictures on %s and keeps the following unanswered turn', async provider => {
  const r = setup(provider)
  r.proxy.send('a', [], [], 'a'); r.runs[0].host.event(text('Starting'))
  r.proxy.send('b', [{ mediaType: 'image/png', data: 'png' }], ['/b.png'], 'b')
  r.runs[0].host.event(text('Both answered'))
  r.runs[0].host.event({ type: 'result', result: 'Both answered', subtype: 'success' })
  r.proxy.send('c', [], [], 'c')
  r.runs[0].host.exit(1, 'ECONNRESET')
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs[1].send.mock.calls).toEqual([['c', [], [], 'c']])
})

it('a requesting event and storage echoes do not settle later Claude turns without result IDs', async () => {
  const r = setup()
  for (const uuid of ['a', 'b', 'c']) {
    r.proxy.send(uuid, [], [], uuid)
    r.runs[0].host.event({ type: 'user', uuid, message: { content: [{ type: 'text', text: uuid }] } })
  }
  r.runs[0].host.event({ type: 'system', subtype: 'status', status: 'requesting' })
  r.runs[0].host.event(text('a answered'))
  r.runs[0].host.event({ type: 'result', result: 'a answered' })
  r.runs[0].host.event(text('b answered'))
  r.runs[0].host.event({ type: 'result', result: 'b answered' })
  r.proxy.send('unread picture', [{ mediaType: 'image/png', data: 'image' }], ['/c.png'], 'd')
  r.runs[0].host.exit(1, 'ECONNRESET')
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs[1].send.mock.calls).toEqual([
    [expect.stringContaining('Continue'), [], []],
    ['unread picture', [{ mediaType: 'image/png', data: 'image' }], ['/c.png'], 'd']
  ])
})

it.each([undefined, 'child'])('retry frames cannot cut task starts, snapshot gaps or task ends (parent=%s)', async parent => {
  const r = setup()
  const kill = vi.fn(); r.runs[0].backend.kill = kill
  r.proxy.send('build', [], [], 'a')
  for (const event of [
    { subtype: 'task_started', task_id: 'bg', task_type: 'local_agent', is_backgrounded: true },
    { subtype: 'background_tasks_changed', tasks: [] },
    { subtype: 'task_notification', task_id: 'bg', status: 'completed' }
  ]) {
    r.runs[0].host.event({ type: 'system', parent_tool_use_id: parent, ...event })
    r.runs[0].host.event({ type: 'system', subtype: 'api_retry', attempt: 2 })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(r.runs).toHaveLength(1)
    expect(kill).not.toHaveBeenCalled()
  }
  expect(r.events.filter(e => e.subtype === 'api_retry')).toHaveLength(3)
})

it.each(['result', 'exit', 'missing conversation'])('waits for process-tree confirmation on terminal %s recovery', async kind => {
  let ended!: (gone: boolean) => void
  const r = setup('claude', () => new Promise(resolve => { ended = resolve }))
  r.proxy.send('a', [], [], 'a')
  if (kind === 'result') r.runs[0].host.event(failed)
  else r.runs[0].host.exit(1, kind === 'exit' ? 'ECONNRESET' : 'No conversation found')
  r.proxy.send('b', [], [], 'b')
  await vi.advanceTimersByTimeAsync(30_000)
  expect(r.runs).toHaveLength(1)
  ended(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(r.runs).toHaveLength(2)
  expect(r.runs[1].send.mock.calls.map(c => c[0])).toEqual(['a', 'b'])
})

it('does not replace a tree whose termination failed or launch after stop during termination', async () => {
  for (const stop of [false, true]) {
    let ended!: (gone: boolean) => void
    const r = setup('claude', () => new Promise(resolve => { ended = resolve }))
    r.proxy.send('a', [], [], 'a'); r.runs[0].host.event(failed)
    await vi.advanceTimersByTimeAsync(2000)
    if (stop) r.proxy.kill()
    ended(stop)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.runs).toHaveLength(1)
    if (!stop) expect(r.events.at(-1)?.message).toMatch(/has not stopped/)
  }
})

it('backs off, pauses at the transport budget, and preserves IDs and pictures for a manual retry', async () => {
  const r = setup()
  const picture = [{ mediaType: 'image/png', data: 'image' }]
  r.proxy.send('waiting', picture, ['/picture.png'], 'a')
  for (const delay of [2000, 4000, 8000, 16000, 30000]) {
    const count = r.runs.length
    r.runs.at(-1)!.host.event(failed)
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(r.runs).toHaveLength(count)
    await vi.advanceTimersByTimeAsync(1)
    expect(r.runs).toHaveLength(count + 1)
  }
  r.runs.at(-1)!.host.event(failed)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(r.runs).toHaveLength(6)
  expect(r.events.at(-1)?.message).toMatch(/paused after five automatic retries/)
  expect(r.proxy.send('try now', [], [], 'b')).toBe(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(r.runs[6].send.mock.calls).toEqual([
    ['waiting', picture, ['/picture.png'], 'a'], ['try now', [], [], 'b']
  ])
  // Mere metadata/output or DNS success does not replenish the budget.
  r.runs[6].host.event({ type: 'stream_event', event: { type: 'message_start' } })
  r.runs[6].host.event(text('Still trying; no completed answer.'))
  r.runs[6].host.event(failed)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(r.runs).toHaveLength(7)
  r.proxy.send('again', [], [], 'c'); await vi.advanceTimersByTimeAsync(0)
  r.runs[7].host.event(text('Answered'))
  r.runs[7].host.event({ type: 'result', result: 'Answered', user_message_uuids: ['a', 'b', 'c'] })
  r.runs[7].host.exit(1, 'ECONNRESET')
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs).toHaveLength(9)
})

it('hard interrupt during retirement cannot report completion before the old tree is gone', async () => {
  let ended!: (gone: boolean) => void
  const r = setup('claude', () => new Promise(resolve => { ended = resolve }))
  r.proxy.send('a', [], [], 'a'); r.runs[0].host.event(failed)
  let complete = false
  const interrupt = r.proxy.hardInterrupt().then(ok => { complete = true; return ok })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(complete).toBe(false)
  expect(r.runs).toHaveLength(1)
  ended(true)
  expect(await interrupt).toBe(true)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(r.runs).toHaveLength(1)
})
