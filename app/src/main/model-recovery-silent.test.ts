import { afterEach, describe, expect, it, vi } from 'vitest'
import { SAY_SILENT_MS, setReachabilityProbe, startWithModelRecovery } from './model-recovery'
import { apiReachable } from './net-probe'
import type { AgentBackend, SessionHost } from './agent-backend'

/**
 * Claude's own program retries a silent connection for up to 17 minutes before it says that it failed (a Conductor,
 * 2026-12-30 08:09: retries after 328, 554, 851 and 907 s, the end after 962 s; a new process then answered in 59 s).
 * The stand-in here has those times. Nothing that may still be alive is ever cut.
 */
const proxies: AgentBackend[] = []
afterEach(() => { proxies.splice(0).forEach((p) => p.kill()); setReachabilityProbe(apiReachable); vi.useRealTimers() })
const MIN = 60_000
const RETRIES = [328, 554, 851, 907].map((s) => s * 1000)
const GIVES_UP = 962_000
const SILENT = 'API Error: No response from API (waited 3m, then 5m on the retry).'
const awake = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
type Ev = Record<string, unknown>
type Run = { host: SessionHost; send: ReturnType<typeof vi.fn<AgentBackend['send']>>; gone: boolean }
let chats = 0

function setup(provider: 'claude' | 'codex' = 'claude') {
  vi.useFakeTimers()
  setReachabilityProbe(async () => true)
  const from = Date.now()
  const runs: Run[] = []
  const log: Ev[] = []
  /** What each new process does with its first message. */
  let behave: (run: Run, n: number) => void = () => {}
  let proxy!: AgentBackend
  startWithModelRecovery((_o, _c, host) => {
    const run: Run = { host, gone: false, send: vi.fn<AgentBackend['send']>(() => { if (run.send.mock.calls.length === 1) behave(run, runs.indexOf(run)); return true }) }
    runs.push(run)
    const end = (): void => { run.gone = true }
    host.ready({ send: run.send, writable: true, kill: end, interrupt() {}, hardInterrupt: async () => true, killAndWait: async () => { end(); return true } })
  }, { provider, chatId: `silent-${chats++}`, resumeSessionId: 'saved' }, {}, {
    ready: (b) => { proxy = b }, event: (e) => log.push({ ...e, at: Date.now() - from }), stderr() {}, exit() {}, resumeLost() {}, limit() {}
  })
  proxies.push(proxy)
  const event = (e: Ev, run = runs.at(-1)!): void => { if (!run.gone) run.host.event(e) }
  const at = (ms: number, run: Run, e: Ev): unknown => setTimeout(() => event(e, run), ms)
  const answer = (run: Run): void => {
    event({ type: 'assistant', message: { content: [{ type: 'text', text: 'Here' }] } }, run)
    event({ type: 'result', subtype: 'success', result: 'Here', user_message_uuids: run.send.mock.calls.map((c) => c[3]) }, run)
  }
  /** The real case: silent, with its own retries, then the end. */
  const silent = (run: Run): void => {
    RETRIES.forEach((ms, i) => at(ms, run, { type: 'system', subtype: 'api_retry', attempt: i + 1, error_status: null }))
    setTimeout(() => {
      event({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: SILENT }] } }, run)
      event({ type: 'result', subtype: 'success', is_error: true, result: SILENT }, run)
    }, GIVES_UP)
  }
  return {
    runs, log, proxy, event, answer, silent, at,
    behave: (f: typeof behave) => { behave = f },
    given: (n = -1) => runs.at(n)!.send.mock.calls.map((c) => c[0]),
    ends: () => log.filter((e) => e.type === 'result').length,
    answeredAt: () => (log.find((e) => e.type === 'result' && e.result === 'Here')?.at as number) / MIN,
    /** The recovery lines as the chat shows them: a known id is rewritten where it stands. */
    lines: () => {
      const out = new Map<unknown, { at: number; text: string }>()
      for (const e of log) if (e.subtype === 'model_recovery') out.set(e.noticeId, { at: out.get(e.noticeId)?.at ?? (e.at as number), text: String(e.message) })
      return [...out.values()]
    }
  }
}
const retry = (status: number | null = null): Ev => ({ type: 'system', subtype: 'api_retry', attempt: 1, error_status: status })
const status = (s: string | null): Ev => ({ type: 'system', subtype: 'status', status: s })

describe('silent, with its own retries', () => {
  it('the case of 08:09: said within about two minutes, answered after 6.5 instead of 17', async () => {
    const r = setup()
    r.behave((run, n) => (n ? setTimeout(() => r.answer(run), 59_000) : r.silent(run)))
    r.proxy.send('one', [], [], 'a')
    await awake(SAY_SILENT_MS + 10_000)
    expect(r.lines()).toEqual([{ at: expect.any(Number), text: expect.stringMatching(/^No answer from Claude for 2 min yet\. .*kept/) }])
    r.proxy.send('two', [{ mediaType: 'image/png', data: 'x' }], ['/p.png'], 'b')
    await awake(4 * MIN)
    expect(r.lines().at(-1)!.text).toMatch(/^No answer from Claude for 5 min\. Trying again/)
    await awake(40 * MIN)
    expect(r.answeredAt()).toBeLessThan(6.7)
    // One line for all of it, and it no longer says that it tries.
    expect(r.lines().map((l) => l.text).join()).not.toMatch(/Trying again|yet\./)
    expect([r.runs.length, r.ends(), r.proxy.kept]).toEqual([2, 1, false])
    expect(r.runs[1].send.mock.calls).toEqual([
      ['one', [], [], 'a'], ['two', [{ mediaType: 'image/png', data: 'x' }], ['/p.png'], 'b']
    ])
  })
  it('nobody gets an answer for 17 minutes: it comes back by itself, no pause', async () => {
    const r = setup()
    const from = Date.now()
    r.behave((run) => (Date.now() - from < 17 * MIN ? r.silent(run) : setTimeout(() => r.answer(run), 59_000)))
    r.proxy.send('one', [], [], 'a')
    await awake(10 * MIN)
    r.proxy.send('two', [], [], 'b')
    await awake(60 * MIN)
    expect(r.answeredAt()).toBeLessThan(25)
    expect(r.given()).toEqual(['one', 'two'])
    expect(r.ends()).toBe(1)
    expect(r.log.map((e) => e.message).join()).not.toMatch(/paused/i)
  })
  it('nobody ever answers: it says so all along and pauses after half an hour, with everything kept', async () => {
    const r = setup()
    r.behave(r.silent)
    r.proxy.send('one', [], [], 'a')
    await awake(3 * 60 * MIN)
    expect(r.runs.length).toBeLessThanOrEqual(6)
    expect([r.ends(), r.proxy.kept]).toEqual([1, true])
    expect(r.log.find((e) => e.type === 'result')!.at as number).toBeLessThan(36 * MIN)
    expect(r.lines().at(-1)!.text).toMatch(/paused after .* kept/)
    r.behave((run) => r.answer(run))
    r.proxy.send('two', [], [], 'b')
    await awake(MIN)
    expect(r.given()).toEqual(['one', 'two'])
    expect(r.proxy.kept).toBe(false)
  })
  it('a clean-up on a dead connection ends in the pause too, not in six times 16 minutes', async () => {
    const r = setup()
    r.behave((run) => { r.event(status('compacting'), run); r.silent(run) })
    r.proxy.send('one', [], [], 'a')
    await awake(3 * 60 * MIN)
    expect([r.runs.length, r.ends(), r.proxy.kept]).toEqual([2, 1, true])
    expect(r.lines().at(-1)!.text).toMatch(/paused after .* kept/)
  })
  it('after some work it goes on, and does not do that work again', async () => {
    const r = setup()
    r.proxy.send('one', [], [], 'a')
    r.event({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash' }] } })
    r.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } })
    await awake(328_000)
    r.event(retry())
    await awake(3000)
    expect(r.runs).toHaveLength(2)
    expect(r.given()).toEqual([expect.stringMatching(/^Continue the pending/)])
  })
})

describe('never cut', () => {
  const HOLDS: [string, Ev[]][] = [
    ['an open step', [{ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash' }] } }]],
    ['a background task', [{ type: 'system', subtype: 'task_started', task_id: 'b1' }]],
    ['background tasks, as a list', [{ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1' }] }]],
    ['a clean-up', [status('compacting')]]
  ]
  it.each(HOLDS)('%s, however long and whatever is retried', async (_n, events) => {
    const r = setup()
    r.proxy.send('one', [], [], 'a')
    events.forEach((e) => r.event(e))
    for (let i = 0; i < 6; i++) { await awake(6 * MIN); r.event(retry()) }
    expect([r.runs.length, r.runs[0].gone, r.ends()]).toEqual([1, false, 0])
    r.answer(r.runs[0])
    expect([r.ends(), r.proxy.kept]).toEqual([1, false])
  })
  it('a background task that is over holds nothing any more', async () => {
    const r = setup()
    r.proxy.send('one', [], [], 'a')
    r.event({ type: 'system', subtype: 'task_started', task_id: 'b1' })
    r.event({ type: 'system', subtype: 'task_notification', task_id: 'b1' })
    await awake(328_000)
    r.event(retry())
    await awake(3000)
    expect(r.runs).toHaveLength(2)
  })
  it.each([['a clean-up', status('compacting')], ['a long step', HOLDS[0][1][0]]])('%s is not called "no answer"', async (_n, e) => {
    const r = setup()
    r.proxy.send('one', [], [], 'a')
    r.event(e)
    await awake(20 * MIN)
    expect(r.lines()).toEqual([])
  })
  it('after a long clean-up the silence starts from nothing', async () => {
    const r = setup()
    r.proxy.send('one', [], [], 'a')
    r.event(status('compacting'))
    await awake(10 * MIN)
    r.event({ type: 'system', subtype: 'compact_boundary' })
    r.event(status(null))
    await awake(MIN)
    r.event(retry())
    await awake(3000)
    expect([r.runs.length, r.lines()]).toEqual([1, []])
  })
  it('long thinking: no line, no cut', async () => {
    const r = setup()
    r.proxy.send('one', [], [], 'a')
    r.event({ type: 'stream_event', event: { type: 'message_start' } })
    await awake(25 * MIN)
    expect([r.runs.length, r.lines()]).toEqual([1, []])
  })
  it('a slow answer without a failed try is waited for, however long', async () => {
    const r = setup()
    r.proxy.send('one', [], [], 'a')
    await awake(45 * MIN)
    expect(r.runs).toHaveLength(1)
    r.answer(r.runs[0])
    expect(r.lines().map((l) => l.text)).toEqual(['Claude answered after 45 min. Carrying on.'])
  })
  it('an early failed try, then the slowest healthy answer', async () => {
    const r = setup()
    r.proxy.send('one', [], [], 'a')
    await awake(90_000)
    r.event(retry())
    await awake(199_000)
    r.answer(r.runs[0])
    expect([r.runs.length, r.ends()]).toEqual([1, 1])
  })
  it('a server that answers with a code is left to Claude', async () => {
    const r = setup()
    r.proxy.send('one', [], [], 'a')
    await awake(6 * MIN)
    r.event(retry(529))
    await awake(MIN)
    expect(r.runs).toHaveLength(1)
  })
  it('a Mac that slept is not a silent Claude', async () => {
    const r = setup()
    r.proxy.send('one', [], [], 'a')
    await awake(MIN)
    vi.setSystemTime(Date.now() + 60 * MIN)
    r.event(retry())
    await awake(MIN)
    expect([r.runs.length, r.lines()]).toEqual([1, []])
  })
  it("Superagent's own tidying is never restarted or announced", async () => {
    const r = setup()
    r.proxy.send('/compact', [], [], 'c', true)
    await awake(6 * MIN)
    r.event(retry())
    await awake(MIN)
    expect([r.runs.length, r.lines()]).toEqual([1, []])
  })
  it('another agent program, which says nothing of its requests, gets no such line', async () => {
    const r = setup('codex')
    r.proxy.send('one', [], [], 'a')
    await awake(20 * MIN)
    expect([r.runs.length, r.lines()]).toEqual([1, []])
  })
})
