import { afterEach, expect, it, vi } from 'vitest'
import { setReachabilityProbe, startWithModelRecovery } from './model-recovery'
import type { AgentBackend, SessionHost } from './agent-backend'

const running: AgentBackend[] = []
afterEach(() => { running.splice(0).forEach(b => b.kill()); vi.useRealTimers() })
function standIn() {
  vi.useFakeTimers()
  setReachabilityProbe(async () => true)
  const runs: { host: SessionHost; send: ReturnType<typeof vi.fn> }[] = []
  const events: Record<string, unknown>[] = []
  let proxy!: AgentBackend
  startWithModelRecovery((_opts, _ctx, host) => {
    const send = vi.fn(() => true)
    runs.push({ host, send })
    host.ready({ send, writable: true, kill() {}, interrupt() {}, hardInterrupt: async () => true })
  }, { provider: 'claude', resumeSessionId: 'saved' }, {}, {
    ready: b => { proxy = b }, event: e => events.push(e), stderr() {}, exit() {}, resumeLost() {}, limit() {}
  })
  running.push(proxy)
  return { runs, proxy, events }
}
const text = (s: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text: s }] } })
const error = { type: 'result', is_error: true, result: 'ECONNRESET' }

it('retains four unread follow-ups with their picture after an earlier response and connection failure', async () => {
  const r = standIn()
  r.proxy.send('original task', [], [], 'first')
  r.runs[0].host.event(text('A step already ran.'))
  const image = [{ mediaType: 'image/png', data: 'picture' }]
  for (let i = 0; i < 4; i++) r.proxy.send(`follow-up ${i}`, i === 0 ? image : [], i === 0 ? ['/picture.png'] : [], `q${i}`)
  r.runs[0].host.event(error)
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs).toHaveLength(2)
  expect(r.runs[1].send.mock.calls.map(c => c[0])).toEqual([
    expect.stringContaining('Do not repeat completed actions'), ...[0, 1, 2, 3].map(i => `follow-up ${i}`)
  ])
  expect(r.runs[1].send.mock.calls[1].slice(1)).toEqual([image, ['/picture.png'], 'q0'])
})

it('a success for the old turn cannot discard queued messages before the process dies', async () => {
  const r = standIn()
  r.proxy.send('first', [], [], 'first')
  r.runs[0].host.event(text('Finished first.'))
  r.proxy.send('second', [], [], 'second')
  r.runs[0].host.event({ type: 'result', subtype: 'success', result: 'Finished first.', user_message_uuids: ['first'] })
  r.runs[0].host.exit(1, 'ECONNRESET')
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs[1].send.mock.calls.map(c => c[0])).toEqual(['second'])
})

it('an echoed UUID is resumed, an unread identical message is delivered once, and no echo is displayed', async () => {
  const r = standIn()
  r.proxy.send('same words', [], [], 'a')
  r.proxy.send('same words', [], [], 'b')
  r.runs[0].host.event({ type: 'user', uuid: 'a', message: { content: [{ type: 'text', text: 'same words' }] } })
  r.runs[0].host.event(error)
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs[1].send.mock.calls).toEqual([
    [expect.stringContaining('Do not repeat completed actions'), [], []],
    ['same words', [], [], 'b']
  ])
  expect(r.events.some(e => e.type === 'user')).toBe(false)
  r.runs[0].host.exit(1, 'ECONNRESET') // a late exit cannot replay anything
  expect(r.runs).toHaveLength(2)
})

it('two failures preserve the unread picture and order without multiplying continuations', async () => {
  const r = standIn()
  r.proxy.send('work', [], [], 'a')
  r.runs[0].host.event(text('Started.'))
  r.proxy.send('picture', [{ mediaType: 'image/png', data: 'png' }], ['/kept.png'], 'b')
  for (let i = 0; i < 2; i++) {
    r.runs[i].host.event(error)
    await vi.advanceTimersByTimeAsync(2000 * 2 ** i)
  }
  expect(r.runs[2].send.mock.calls.map(c => c[0])).toEqual([
    expect.stringContaining('Do not repeat completed actions'), 'picture'
  ])
})

it('a child result cannot settle the parent queue', async () => {
  const r = standIn()
  r.proxy.send('parent', [], [], 'parent')
  r.runs[0].host.event({ type: 'result', parent_tool_use_id: 'child', result: 'child finished' })
  r.runs[0].host.event(error)
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs[1].send.mock.calls.map(c => c[0])).toEqual(['parent'])
})

it('does not replace an unacknowledged follow-up when an older request produces output', async () => {
  const r = standIn()
  r.proxy.send('first', [], [], 'first')
  r.runs[0].host.event({ type: 'user', uuid: 'first', message: { content: [{ type: 'text', text: 'first' }] } })
  r.proxy.send('unread', [], [], 'unread')
  r.runs[0].host.event({ type: 'system', subtype: 'status', status: 'requesting' })
  r.runs[0].host.event(text('An older request finished.'))
  r.runs[0].host.event(error)
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs[1].send.mock.calls.map(c => c[0])).toEqual([expect.stringContaining('Continue'), 'unread'])
  r.runs[1].host.event(text('Resuming.'))
  r.runs[1].host.event(error)
  await vi.advanceTimersByTimeAsync(4000)
  expect(r.runs[2].send.mock.calls.map(c => c[0])).toEqual([expect.stringContaining('Continue'), 'unread'])
})

it('keeps retry frames informational and resumes only after a terminal failure', async () => {
  const r = standIn()
  r.proxy.send('work', [], [], 'a')
  r.runs[0].host.event(text('One action completed.'))
  r.proxy.send('follow-up', [], [], 'b')
  r.runs[0].host.event({ type: 'system', subtype: 'api_retry', attempt: 2 })
  await vi.advanceTimersByTimeAsync(1999)
  expect(r.runs).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(600000)
  expect(r.runs).toHaveLength(1)
  r.runs[0].host.event(error)
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs).toHaveLength(2)
  expect(r.runs[1].send.mock.calls.map(c => c[0])).toEqual([expect.stringContaining('Continue'), 'follow-up'])
})

it.each(['background', 'permission', 'own compact'])('never cuts %s for a retry frame', async kind => {
  const r = standIn()
  r.proxy.send(kind === 'own compact' ? '/compact' : 'work', [], [], 'a', kind === 'own compact')
  if (kind === 'background') r.runs[0].host.event({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ id: 'build' }] })
  if (kind === 'permission') r.runs[0].host.event({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'ask', name: 'AskUserQuestion' }] } })
  r.runs[0].host.event({ type: 'system', subtype: 'api_retry', attempt: 2 })
  await vi.advanceTimersByTimeAsync(600000)
  expect(r.runs).toHaveLength(1)
})

it('keeps acknowledgement of a later stored message when only the older turn ends', async () => {
  const r = standIn()
  for (const uuid of ['first', 'second']) {
    r.proxy.send(uuid, [], [], uuid)
    r.runs[0].host.event({ type: 'user', uuid, message: { content: [{ type: 'text', text: uuid }] } })
  }
  r.runs[0].host.event(text('Finished first.'))
  r.runs[0].host.event({ type: 'result', subtype: 'success', result: 'Finished first.', user_message_uuids: ['first'] })
  r.runs[0].host.exit(1, 'ECONNRESET')
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs[1].send.mock.calls.map(c => c[0])).toEqual([expect.stringContaining('Continue')])
})

it('does not invent a user request when an idle process emitted output before disconnecting', async () => {
  const r = standIn()
  r.runs[0].host.event(text('Background notification.'))
  r.runs[0].host.event(error)
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs[1].send).not.toHaveBeenCalled()
})
