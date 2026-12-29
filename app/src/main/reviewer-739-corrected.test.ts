import { afterEach, expect, it, vi } from 'vitest'
import { setReachabilityProbe, startWithModelRecovery } from './model-recovery'
import type { AgentBackend, SessionHost } from './agent-backend'

const running: AgentBackend[] = []
afterEach(() => { running.splice(0).forEach(b => b.kill()); vi.useRealTimers() })
function standIn(provider: 'claude' | 'codex' | 'antigravity' = 'claude') {
  vi.useFakeTimers()
  setReachabilityProbe(async () => true)
  const runs: { host: SessionHost; send: ReturnType<typeof vi.fn> }[] = []
  const events: Record<string, unknown>[] = []
  let proxy!: AgentBackend
  startWithModelRecovery((_opts, _ctx, host) => {
    const send = vi.fn(() => true)
    runs.push({ host, send })
    host.ready({ send, writable: true, kill() {}, interrupt() {}, hardInterrupt: async () => true })
  }, { provider, resumeSessionId: 'saved' }, {}, {
    ready: b => { proxy = b }, event: e => events.push(e), stderr() {}, exit() {}, resumeLost() {}, limit() {}
  })
  running.push(proxy)
  return { runs, proxy, events }
}
const text = (s: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text: s }] } })


it.each(['codex', 'antigravity'] as const)('does not replay an answered steered message on %s', async provider => {
  const r = standIn(provider)
  r.proxy.send('first', [], [], 'a')
  r.runs[0].host.event(text('Starting'))
  r.proxy.send('also do second', [], [], 'b')
  r.runs[0].host.event(text('Both requests completed'))
  r.runs[0].host.event({ type: 'result', subtype: 'success', result: 'Both requests completed' })
  r.runs[0].host.exit(1, 'ECONNRESET')
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs[1].send.mock.calls).toEqual([])
})
it('keeps an acknowledged later turn when an older CLI result has no UUID list', async () => {
  const r = standIn()
  for (const uuid of ['first', 'second']) {
    r.proxy.send(uuid, [], [], uuid)
    r.runs[0].host.event({ type: 'user', uuid, message: { content: [{ type: 'text', text: uuid }] } })
  }
  r.runs[0].host.event(text('First complete'))
  r.runs[0].host.event({ type: 'result', subtype: 'success', result: 'First complete' })
  r.runs[0].host.exit(1, 'ECONNRESET')
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs[1].send.mock.calls.length).toBeGreaterThan(0)
})
it('bounds consecutive early transport replacements when reachability succeeds', async () => {
  const r = standIn()
  r.proxy.send('work', [], [], 'a')
  for (let i=0; i<10; i++) {
    // The newest process, whichever it is: a working limit or pause leaves fewer than one per round.
    r.runs[r.runs.length - 1].host.event({ type: 'system', subtype: 'api_retry', attempt: 2 })
    await vi.advanceTimersByTimeAsync(2000)
  }
  expect(r.runs.length).toBeLessThan(11)
})

it('does not kill a task announced by task_started before the next task snapshot', async () => {
 const r = standIn()
 r.proxy.send('run build', [], [], 'a')
 r.runs[0].host.event({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tool1', name: 'Bash', input: { command: 'build', run_in_background: true } }] } })
 r.runs[0].host.event({ type: 'system', subtype: 'task_started', task_id: 'bg1', tool_use_id: 'tool1', task_type: 'local_bash', is_backgrounded: true })
 r.runs[0].host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool1', content: 'Running in background' }] } })
 r.runs[0].host.event({ type: 'system', subtype: 'api_retry', attempt: 2 })
 await vi.advanceTimersByTimeAsync(2000)
 expect(r.runs).toHaveLength(1)
})

it('waits for the old process to exit before starting its replacement', async () => {
 vi.useFakeTimers()
 setReachabilityProbe(async () => true)
 let alive = 0
 let peak = 0
 let h!: SessionHost
 let proxy!: AgentBackend
 startWithModelRecovery((_o, _c, host) => {
   alive++; peak = Math.max(peak, alive); h = host
   host.ready({ writable: true, send: () => true, interrupt() {}, hardInterrupt: async () => true,
     kill() { setTimeout(() => { alive-- }, 4000) } })
 }, { provider: 'claude', resumeSessionId: 'saved' }, {}, {
   ready: b => { proxy = b }, event() {}, stderr() {}, exit() {}, resumeLost() {}, limit() {}
 })
 running.push(proxy)
 proxy.send('work', [], [], 'a')
 h.event({ type: 'system', subtype: 'api_retry', attempt: 2 })
 await vi.advanceTimersByTimeAsync(2000)
 expect(peak).toBe(1)
})
