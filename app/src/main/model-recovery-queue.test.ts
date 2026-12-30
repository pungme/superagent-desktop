import { afterEach, describe, expect, it, vi } from 'vitest'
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

/** Superagent's own /compact, ended for a message (#721's second review, minor points 1 and 2). */
const status = (s: string | null) => ({ type: 'system', subtype: 'status', status: s })
function endedFor(...messages: string[]) {
  const r = standIn()
  r.proxy.send('/compact', [], [], 'own', true)
  r.runs[0].host.event(status('compacting'))
  r.proxy.interrupt()
  for (const m of messages) r.proxy.send(m, [], [], m)
  return { ...r, say: (e: Record<string, unknown>) => r.runs.at(-1)!.host.event(e), given: (n: number) => r.runs[n].send.mock.calls.map(c => c[0]), results: () => r.events.filter(e => e.type === 'result') }
}
it.each([
  ['a success with words', { subtype: 'success', result: 'Compaction canceled.' }],
  ['an empty success', { subtype: 'success', result: '' }],
  ['an error', { subtype: 'error_during_execution', is_error: true, result: 'Compaction canceled.' }],
  ['a network error', { subtype: 'success', is_error: true, result: 'ECONNRESET' }]
])('the ended compaction reports %s: a message whose own turn then fails is sent again, once', async (_n, end) => {
  const r = endedFor('one', 'two')
  r.say({ type: 'result', ...end })
  expect([r.runs.length, r.results().length]).toEqual([1, 1])
  r.say(error)
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs).toHaveLength(2)
  expect(r.given(1)).toEqual(['one', 'two'])
})
it.each([
  ['its answer begins', [text('Here is')], []],
  ['the model is asked again after the compaction', [status(null), status('requesting')], []],
  ['only its result shows it, by its id', [], ['one']]
])('the ended compaction gets no result; %s: the turn is the message’s', async (_n, shows, ids) => {
  const r = endedFor('one')
  // An answer can only begin once nothing is compacted any more.
  if (shows.length === 1) r.say(status(null))
  for (const e of shows) r.say(e)
  r.say({ ...error, ...(ids.length ? { user_message_uuids: ids } : {}) })
  // Ours ended quietly, and the failure is not shown as an answer but tried again.
  expect(r.results()).toHaveLength(1)
  expect(r.results()[0]).toMatchObject({ interrupted: true })
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs).toHaveLength(2)
  expect(r.given(1).at(-1)).toMatch(/^(one|Continue the pending)/)
  expect(r.given(1)).toHaveLength(1)
})
it('what a compaction itself says while it runs is no answer to the message behind it', () => {
  const r = endedFor('one')
  r.say(text('Summary of the conversation'))
  r.say(status('requesting'))
  expect(r.results()).toHaveLength(0)
})

/** #767's review of that fix (N1 to N3). `ids`: as the real CLI says whose request or result it is. */
const delta = (t: string) => ({ type: 'stream_event', event: { delta: { text: t } } })
const cutResult = (...ids: string[]) => ({ type: 'result', subtype: 'error_during_execution', is_error: true, ...(ids.length ? { user_message_uuids: ids } : {}) })
describe('the compaction’s own events are not the message’s turn', () => {
  it.each([
    ['a request while it runs', [status('requesting')]],
    ['a request that names it', [{ ...status('requesting'), user_message_uuids: ['own'] }]],
    ['a request after its end that names it', [status(null), { ...status('requesting'), user_message_uuids: ['own'] }]],
    ['a change of the permission mode', [{ ...status(null), permissionMode: 'default' }]]
  ])('%s, then its summary: when it fails the healthy process stays', async (n, said) => {
    const r = endedFor('one')
    for (const e of said) r.say(e)
    if (!n.includes('after its end')) r.say(delta('Summary'))
    expect(r.results()).toHaveLength(0)
    r.say({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Error during compaction' })
    await vi.advanceTimersByTimeAsync(5000)
    expect([r.runs.length, r.results().length]).toEqual([1, 1])
    // The message's own failure still is one.
    r.say(error)
    await vi.advanceTimersByTimeAsync(2000)
    expect(r.given(1)).toEqual(['one'])
  })
})
describe('Stop, then a new message at once', () => {
  const stopped = () => {
    const r = endedFor('one')
    r.proxy.interrupt()
    r.proxy.send('two', [], [], 'two')
    return r
  }
  it.each([
    ['no result of the compaction', [status(null), delta('late'), cutResult('one')]],
    ['no result of the compaction, no ids', [status(null), delta('late'), cutResult()]],
    ['no result, no words', [status(null), cutResult('one')]],
    ['the connection drops under the stopped turn', [status(null), delta('late'), { ...error, user_message_uuids: ['one'] }]],
    ['the compaction has its result', [status(null), cutResult('own'), delta('late'), cutResult('one')]],
    ['the compaction has its result, no ids', [status(null), cutResult(), delta('late'), cutResult()]]
  ])('%s: the stopped one stays stopped, the new one is still tried again', async (_n, said) => {
    const r = stopped()
    for (const e of said) r.say(e)
    await vi.advanceTimersByTimeAsync(5000)
    expect(r.runs).toHaveLength(1)
    expect(r.results().every(e => e.interrupted)).toBe(true)
    r.say({ ...error, user_message_uuids: ['two'] })
    await vi.advanceTimersByTimeAsync(5000)
    expect(r.runs).toHaveLength(2)
    expect(r.given(1)).toEqual(['two'])
  })
  it('the CLI never begins the stopped one: a failure of the new one is no leftover of it', async () => {
    const r = stopped()
    r.say(status(null))
    r.say(cutResult('own'))
    r.say(delta('Hi'))
    r.say({ ...error, user_message_uuids: ['two'] })
    await vi.advanceTimersByTimeAsync(5000)
    expect(r.runs).toHaveLength(2)
  })
  // #767's second look: the failure passed for the stopped one's, and the new message got no answer and no word.
  describe.each([
    ['the compaction has its result', [status(null), cutResult('own')]],
    ['no result of the compaction', [status(null)]]
  ])('both taken into one turn, %s', (_c, before) => {
    it.each([
      ['a 500', { is_error: true, result: 'API Error: 500 Internal server error' }],
      ['a network error', { is_error: true, result: 'ECONNRESET' }],
      ['an empty turn', { result: '' }]
    ])('that ends in %s: the new message is sent again, once', async (_n, end) => {
      const r = stopped()
      for (const e of before) r.say(e)
      r.say({ ...status('requesting'), user_message_uuids: ['one', 'two'] })
      r.say({ type: 'result', subtype: 'success', ...end, user_message_uuids: ['one', 'two'] })
      await vi.advanceTimersByTimeAsync(40_000)
      expect(r.runs).toHaveLength(2)
      expect(r.given(1)).toEqual(['two'])
      expect(r.events.some(e => e.subtype === 'model_recovery')).toBe(true)
    })
    // agent.ts renews the sign-in, moves the chat or shows Sign in, and sends the message again.
    it('that ends in a 401: handed on once as a failure, no second process', async () => {
      const r = stopped()
      for (const e of before) r.say(e)
      r.say({ ...status('requesting'), user_message_uuids: ['one', 'two'] })
      r.say({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 401 authentication_error', user_message_uuids: ['one', 'two'] })
      await vi.advanceTimersByTimeAsync(40_000)
      expect(r.runs).toHaveLength(1)
      expect(r.results().filter(e => e.is_error)).toHaveLength(1)
      expect(r.events.some(e => e.subtype === 'model_recovery')).toBe(false)
    })
  })
  it('two were stopped: neither comes back', async () => {
    const r = endedFor('one', 'more')
    r.proxy.interrupt()
    r.proxy.send('two', [], [], 'two')
    for (const e of [status(null), cutResult('own'), cutResult('one'), cutResult('more')]) r.say(e)
    await vi.advanceTimersByTimeAsync(5000)
    expect(r.runs).toHaveLength(1)
  })
})
it('answered while the end of the compaction was never said, and a result without words: not continued', async () => {
  const r = endedFor('one')
  r.say(text('Hi'))
  r.say({ type: 'result', subtype: 'success', result: '', user_message_uuids: ['one'] })
  await vi.advanceTimersByTimeAsync(5000)
  expect(r.runs).toHaveLength(1)
  r.runs[0].host.exit(1, 'ECONNRESET')
  await vi.advanceTimersByTimeAsync(5000)
  expect(r.runs.slice(1).flatMap((_x, i) => r.given(i + 1))).toEqual([])
})
