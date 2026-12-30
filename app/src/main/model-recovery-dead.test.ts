import { afterEach, expect, it, vi } from 'vitest'
import { RECHECK_MS, setReachabilityProbe, startWithModelRecovery } from './model-recovery'
import { apiReachable } from './net-probe'
import type { AgentBackend, SessionHost } from './agent-backend'

/** A dead connection ends in a pause within minutes, with the messages kept (#742's second review, 2026-12-29). */
const proxies: AgentBackend[] = []
afterEach(() => { proxies.splice(0).forEach((p) => p.kill()); setReachabilityProbe(apiReachable); vi.restoreAllMocks(); vi.useRealTimers() })
const RESET = 'API Error: Connection dropped (ECONNRESET). Check the proxy set in HTTPS_PROXY, then try again.'
const SILENT = 'API Error: No response from API (waited 3m, then 5m on the retry). ' + 'If a proxy or gateway on your network holds responses, raise API_TIMEOUT_MS. '.repeat(6)
const STALL = 'API Error: stream idle: no bytes for 180000ms'
const text = (t: string): Record<string, unknown> => ({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } })
let chats = 0
function setup(o: { pid?: number; ends?: () => Promise<boolean>; chatId?: string } = {}) {
  vi.useFakeTimers()
  setReachabilityProbe(async () => true)
  const runs: { host: SessionHost; send: ReturnType<typeof vi.fn> }[] = []
  const events: Record<string, unknown>[] = []
  const chatId = o.chatId ?? `dead-${chats++}`
  const open = (): AgentBackend => {
    let proxy!: AgentBackend
    startWithModelRecovery((_o, _c, host) => {
      const send = vi.fn(() => true)
      runs.push({ host, send })
      host.ready({ send, writable: true, pid: o.pid, kill() {}, interrupt() {}, hardInterrupt: async () => true, killAndWait: o.ends ?? (async () => true) })
    }, { provider: 'claude', chatId, resumeSessionId: 'saved' }, {}, {
      ready: (b) => { proxy = b }, event: (e) => events.push(e), stderr() {}, exit() {}, resumeLost() {}, limit() {}
    })
    proxies.push(proxy)
    return proxy
  }
  return { runs, events, open, proxy: open(), said: () => events.map((e) => String(e.message ?? '')).filter(Boolean) }
}
type R = ReturnType<typeof setup>
const fail = (r: R, why: string): void => {
  r.runs.at(-1)!.host.event(text(why))
  r.runs.at(-1)!.host.event({ type: 'result', subtype: 'success', is_error: true, result: why })
}
const ends = (r: R): number => r.events.filter((e) => e.type === 'result').length

it.each([
  // How long one CLI run takes to give up: measured against a local server.
  ['reset', RESET, 9_500, 6, 2],
  // Silence is tried again for half an hour: an outage of 17 minutes ended by itself (2026-12-30).
  ['never answers', SILENT, 482_000, 4, 33],
  ['stalls midway', STALL, 361_000, 5, 31]
])('%s: pauses in minutes, the turn is over, the message is kept', async (_n, why, runMs, runs, minutes) => {
  const r = setup()
  const from = Date.now()
  r.proxy.send('work', [], [], 'a')
  while (!ends(r)) {
    const n = r.runs.length
    await vi.advanceTimersByTimeAsync(runMs)
    fail(r, why)
    while (r.runs.length === n && !ends(r)) await vi.advanceTimersByTimeAsync(500)
  }
  expect((Date.now() - from) / 60_000).toBeLessThanOrEqual(minutes)
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(r.runs).toHaveLength(runs)
  expect(ends(r)).toBe(1)
  expect(r.said().at(-1)).toMatch(/paused after .* kept/)
  expect(r.said().join()).not.toContain('No response from API')
  expect(r.proxy.kept).toBe(true)
  // Superagent's own tidying must not go in front of it, or drop it.
  expect(r.proxy.send('/compact', [], [], 'c', true)).toBe(false)
  expect(r.proxy.send('again', [], [], 'b')).toBe(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(r.runs.at(-1)!.send.mock.calls.map((c) => c[0])).toEqual(['work', 'again'])
})
it('a slow, healthy answer is never cut', async () => {
  const r = setup()
  r.proxy.send('work', [], [], 'a')
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  expect([r.runs.length, ends(r)]).toEqual([1, 0])
  r.runs[0].host.event(text('Here'))
  await vi.advanceTimersByTimeAsync(60_000)
  fail(r, STALL)
  await vi.advanceTimersByTimeAsync(2000)
  expect([r.runs.length, ends(r)]).toEqual([2, 0])
})
it('a process that would not end: said, a message is kept, and all goes in once when it is gone', async () => {
  let there = true
  vi.spyOn(process, 'kill').mockImplementation(() => { if (there) return true; throw Object.assign(new Error('gone'), { code: 'ESRCH' }) })
  const r = setup({ pid: 4242, ends: async () => false })
  r.proxy.send('work', [], [], 'a')
  fail(r, RESET)
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.said().at(-1)).toMatch(/has not stopped.*kept/)
  expect([ends(r), r.proxy.blocked, r.proxy.kept]).toEqual([1, true, true])
  expect(r.proxy.keep!('more', [], [], 'b')).toBe(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(ends(r)).toBe(2) // it does not say "working" either
  expect(r.runs).toHaveLength(1)
  there = false
  await vi.advanceTimersByTimeAsync(RECHECK_MS)
  expect(r.runs).toHaveLength(2)
  expect(r.runs[1].send.mock.calls.map((c) => c[0])).toEqual(['work', 'more'])
  expect(r.proxy.blocked).toBe(false)
})
it('a new start of the chat looks again too, and takes what was kept', async () => {
  let there = true
  vi.spyOn(process, 'kill').mockImplementation(() => { if (there) return true; throw Object.assign(new Error('gone'), { code: 'ESRCH' }) })
  const r = setup({ pid: 4243, ends: async () => false })
  r.proxy.send('work', [], ['/p.png'], 'a')
  fail(r, RESET)
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.proxy.takeKept!()).toEqual([{ text: 'work', images: [], paths: ['/p.png'] }])
  r.proxy.kill()
  const second = r.open()
  second.send('next', [], [], 'n')
  await vi.advanceTimersByTimeAsync(0)
  expect(r.runs).toHaveLength(1)
  expect(second.blocked).toBe(true)
  second.kill()
  there = false
  r.open().send('third', [], [], 't')
  await vi.advanceTimersByTimeAsync(0)
  expect(r.runs).toHaveLength(2)
  expect(r.runs[1].send.mock.calls.map((c) => c[0])).toEqual(['third'])
})

type Line = { id: string; text: string }
/** The chat as the window draws it: a notice with a known id is rewritten where it stands (EasyChat). */
const drawn = (r: R, said: { at: number; text: string }[]): string[] => {
  const out: Line[] = []
  r.events.forEach((e, i) => {
    for (const m of said) if (m.at === i) out.push({ id: '', text: m.text })
    if (e.subtype !== 'model_recovery') return
    const old = e.noticeId ? out.find((l) => l.id === e.noticeId) : undefined
    if (old) old.text = String(e.message)
    else if (e.offline !== false) out.push({ id: String(e.noticeId ?? ''), text: String(e.message) })
  })
  for (const m of said) if (m.at >= r.events.length) out.push({ id: '', text: m.text })
  return out.map((l) => l.text)
}
const sixResets = async (r: R): Promise<void> => {
  for (const d of [2000, 4000, 8000, 16000, 30000, 0]) { fail(r, RESET); await vi.advanceTimersByTimeAsync(d) }
}
it('a message after a pause that fails too gets its own line below it, and words that agree', async () => {
  const r = setup()
  const said = [{ at: 0, text: 'ONE' }]
  r.proxy.send('ONE', [], [], 'a')
  await sixResets(r)
  for (const text of ['TWO', 'THREE']) {
    said.push({ at: r.events.length, text })
    r.proxy.send(text, [], [], text)
    await vi.advanceTimersByTimeAsync(0)
    fail(r, RESET)
  }
  const lines = drawn(r, said)
  expect(lines.map((l) => (l.includes('paused') ? 'pause' : l))).toEqual(['ONE', 'pause', 'TWO', 'pause', 'THREE', 'pause'])
  expect(lines[1]).toContain('paused after five automatic retries (6 tries)')
  expect(lines[3]).toContain('paused again after 7 tries')
  expect(lines[5]).toContain('paused again after 8 tries')
  // Superagent's own notices bring no line each: thirty in an outage filled a chat once.
  r.proxy.send('[Superagent] news', [], [], 'n', false, true)
  await vi.advanceTimersByTimeAsync(0)
  fail(r, RESET)
  expect(drawn(r, said)).toHaveLength(6)
  // Answered at last: the newest line says so, nothing still says it tries.
  r.proxy.send('FOUR', [], [], 'd')
  await vi.advanceTimersByTimeAsync(0)
  r.runs.at(-1)!.host.event(text('Here'))
  expect(drawn(r, said).at(-1)).toContain('Connection restored')
  expect(drawn(r, said).join()).not.toContain('Trying again')
})
it('a message written while it still tries has the pause below it', async () => {
  const r = setup()
  r.proxy.send('ONE', [], [], 'a')
  fail(r, RESET)
  const said = [{ at: 0, text: 'ONE' }, { at: r.events.length, text: 'TWO' }]
  r.proxy.send('TWO', [], [], 'b')
  await vi.advanceTimersByTimeAsync(2000)
  for (const d of [4000, 8000, 16000, 30000, 0]) { fail(r, RESET); await vi.advanceTimersByTimeAsync(d) }
  expect(drawn(r, said)).toEqual(['ONE', 'Connection to Claude dropped.', 'TWO', expect.stringContaining('paused after five')])
})
it('a process that would not end: each new message has the line below it', async () => {
  vi.spyOn(process, 'kill').mockImplementation(() => true)
  const r = setup({ pid: 4244, ends: async () => false })
  const said = [{ at: 0, text: 'ONE' }]
  r.proxy.send('ONE', [], [], 'a')
  fail(r, RESET)
  await vi.advanceTimersByTimeAsync(2000)
  for (const text of ['TWO', 'THREE']) {
    said.push({ at: r.events.length, text })
    r.proxy.keep!(text, [], [], text)
    await vi.advanceTimersByTimeAsync(1000)
  }
  r.proxy.keep!('[Superagent] news', [], [], 'n', true)
  await vi.advanceTimersByTimeAsync(0)
  expect(drawn(r, said).map((l) => (l.includes('has not stopped') ? 'blocked' : l))).toEqual(['ONE', 'blocked', 'TWO', 'blocked', 'THREE', 'blocked'])
})
it.each([
  ['a 500 after 180 s', 'API Error: 500 Internal server error', 180_000, 2],
  ['a reset after 299 s', RESET, 299_000, 2],
  ['overloaded after 10 s', 'API Error: 529 Overloaded', 10_000, 11]
])('one time limit for every failure: %s', async (_n, why, runMs, runs) => {
  const r = setup()
  const from = Date.now()
  r.proxy.send('work', [], [], 'a')
  while (!ends(r)) {
    const n = r.runs.length
    await vi.advanceTimersByTimeAsync(runMs)
    // The CLI's own error line comes first; it is no sign of life.
    r.runs.at(-1)!.host.event({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: why }] } })
    r.runs.at(-1)!.host.event({ type: 'result', subtype: 'success', is_error: true, result: why })
    while (r.runs.length === n && !ends(r)) await vi.advanceTimersByTimeAsync(500)
  }
  expect(r.runs).toHaveLength(runs)
  expect(Date.now() - from).toBeLessThan(11 * 60_000)
  expect(r.said().at(-1)).toMatch(/[Pp]aused after .* kept/)
})
it('a long step is no waiting on the model: a crash in it is retried', async () => {
  const r = setup()
  r.proxy.send('build', [], [], 'a')
  r.runs[0].host.event({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash' }] } })
  await vi.advanceTimersByTimeAsync(12 * 60_000)
  r.runs[0].host.exit(1, 'provider crashed')
  await vi.advanceTimersByTimeAsync(1000)
  expect(r.runs).toHaveLength(2)
  expect(ends(r)).toBe(0)
})
