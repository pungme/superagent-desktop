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
  ['never answers', SILENT, 482_000, 1, 8.1],
  ['stalls midway', STALL, 361_000, 1, 6.1]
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
it('a slow, healthy answer is never cut, and a night asleep is no silence', async () => {
  const r = setup()
  r.proxy.send('work', [], [], 'a')
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  expect(r.runs).toHaveLength(1)
  fail(r, STALL)
  await vi.advanceTimersByTimeAsync(2000)
  expect(r.runs).toHaveLength(2)
  expect(ends(r)).toBe(0)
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
