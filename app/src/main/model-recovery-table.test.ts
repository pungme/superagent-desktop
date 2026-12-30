import { afterEach, describe, expect, it, vi } from 'vitest'
import { RECHECK_MS, setReachabilityProbe, startWithModelRecovery } from './model-recovery'
import { apiReachable } from './net-probe'
import type { AgentBackend, SessionHost } from './agent-backend'

/**
 * Every way a request can keep failing (#759's fourth review): each row tries again or pauses within the limit with
 * a line that says so, loses or doubles no message, and never restarts for ever. Asleep = the clock jumps and no
 * timer runs, as on a Mac.
 */
const proxies: AgentBackend[] = []
afterEach(() => { proxies.splice(0).forEach((p) => p.kill()); setReachabilityProbe(apiReachable); vi.restoreAllMocks(); vi.useRealTimers() })
const MIN = 60_000
const RESET = 'API Error: Connection dropped (ECONNRESET). x'
const E500 = 'API Error: 500 Internal server error'
const awake = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
const asleep = (ms: number): unknown => vi.setSystemTime(Date.now() + ms)
type Ev = Record<string, unknown>
let chats = 0
function setup(o: { pid?: number; ends?: () => Promise<boolean>; chatId?: string } = {}) {
  vi.useFakeTimers()
  setReachabilityProbe(async () => true)
  const runs: { host: SessionHost; send: ReturnType<typeof vi.fn> }[] = []
  const log: Ev[] = []
  const chatId = o.chatId ?? `table-${chats++}`
  const open = (): AgentBackend => {
    let proxy!: AgentBackend
    startWithModelRecovery((_o, _c, host) => {
      const send = vi.fn(() => true)
      runs.push({ host, send })
      host.ready({ send, writable: true, pid: o.pid, kill() {}, interrupt() {}, hardInterrupt: async () => true, killAndWait: o.ends ?? (async () => true) })
    }, { provider: 'claude', chatId, resumeSessionId: 'saved' }, {}, {
      ready: (b) => { proxy = b }, event: (e) => log.push(e), stderr() {}, exit() {}, resumeLost() {}, limit() {}
    })
    proxies.push(proxy)
    return proxy
  }
  let proxy = open()
  const event = (e: Ev): void => runs.at(-1)!.host.event(e)
  return {
    runs, log, event,
    get proxy() { return proxy },
    reopen: () => (proxy = open()),
    say: (t: string) => { log.push({ me: t }); return proxy.blocked ? proxy.keep!(t, [], [], t) : proxy.send(t, [], [], t) },
    text: (t: string) => event({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } }),
    step: (id: string) => event({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash' }] } }),
    // The CLI's own error line comes first, then the failed result.
    die: (why: string) => {
      event({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: why }] } })
      event({ type: 'result', subtype: 'success', is_error: true, result: why })
    },
    answer: (ids: string[]) => {
      event({ type: 'assistant', message: { content: [{ type: 'text', text: 'Here' }] } })
      event({ type: 'result', subtype: 'success', result: 'Here', user_message_uuids: ids })
    },
    given: () => runs.at(-1)!.send.mock.calls.map((c) => String(c[0]).replace(/^Continue the pending.*/, 'CONTINUE')),
    ends: () => log.filter((e) => e.type === 'result').length,
    /** The chat as the window draws it (EasyChat): a known id is rewritten in place, `offline: false` adds no line. */
    drawn: () => {
      const out: { id: string; t: string }[] = []
      for (const e of log) {
        if (e.me) out.push({ id: '', t: String(e.me) })
        if (e.subtype !== 'model_recovery') continue
        const old = e.noticeId ? out.find((l) => l.id === e.noticeId) : undefined
        if (old) old.t = String(e.message)
        else if (e.offline !== false) out.push({ id: String(e.noticeId ?? ''), t: String(e.message) })
      }
      return out.map((l) => l.t)
    }
  }
}
type R = ReturnType<typeof setup>

const FAILURES = [
  { name: 'silent', why: 'API Error: No response from API (waited 3m, then 5m on the retry).', runMs: 482_000, most: 6 },
  { name: '500', why: E500, runMs: 180_000, most: 11 },
  { name: '529', why: 'API Error: 529 Overloaded', runMs: 10_000, most: 11 },
  { name: 'reset', why: RESET, runMs: 9_500, most: 6 }
]
const SLEEPS: [string, number[]][] = [['awake', []], ['12 min', [12]], ['19 min', [19]], ['1 h twice', [60, 60]], ['8 h', [480]]]
const rows = FAILURES.flatMap((f) => [false, true].flatMap((step) => [false, true].flatMap((progress) =>
  SLEEPS.flatMap(([sleep, naps]) => (naps.length ? [false, true] : [false]).map((late) => ({ f, step, progress, sleep, naps, late,
    name: `${f.name}, ${step ? 'a step open' : 'no step'}, ${progress ? 'progress' : 'no progress'}, ${sleep}${late ? ', error some time after waking' : ''}` }))))))

describe('the whole table', () => {
  it.each(rows)('$name', async ({ f, step, progress, naps, late }) => {
    const r = setup()
    let awakeMs = 0
    const wait = async (ms: number): Promise<void> => { awakeMs += ms; await awake(ms) }
    r.say('work')
    for (let n = 0; !r.ends(); n++) {
      expect(n).toBeLessThan(f.most) // no endless restart
      const run = r.runs.length
      if (progress) r.text(`part ${n}`)
      if (step) r.step(`s${n}`)
      if (n < naps.length) {
        await wait(f.runMs / 2)
        asleep(naps[n] * MIN)
        // The socket error can come before any timer runs, or a while after waking.
        if (late) await wait(7000)
      } else await wait(f.runMs)
      r.die(f.why)
      while (r.runs.length === run && !r.ends()) await wait(500)
      // Sleep is nobody's silence: after each nap it tries again.
      if (n < naps.length) expect([r.runs.length, r.ends()]).toEqual([run + 1, 0])
    }
    // Within the limit: five minutes of waiting (silence: thirty) and the run that passes it; with a step or progress the number of tries.
    const runs = r.runs.length
    const over = step || progress ? f.most * f.runMs : (f.name === 'silent' ? 30 : 5) * MIN + f.runMs
    expect(awakeMs).toBeLessThanOrEqual(over + naps.length * f.runMs + 4 * MIN)
    if (f.name === 'silent' && !step && !progress) expect(runs).toBe(naps.length + 4)
    expect(r.drawn().at(-1)).toMatch(/[Pp]aused after .* kept/)
    expect(r.drawn().join()).not.toContain('Trying again')
    await awake(60 * MIN)
    expect([r.runs.length, r.ends(), r.proxy.kept]).toEqual([runs, 1, true])
    // Nothing lost, nothing twice.
    r.say('again')
    await awake(0)
    expect(r.given()).toEqual([progress || step ? 'CONTINUE' : 'work', 'again'])
    r.answer(['work', 'again'])
    expect(r.proxy.kept).toBe(false)
    expect(r.drawn().join()).not.toContain('Trying again')
    await awake(60 * MIN)
    expect(r.runs).toHaveLength(runs + 1)
  })
})

it.each([
  ['a silent outage', FAILURES[0], 20_000],
  ['a silent outage, longer stalls', FAILURES[0], 50_000],
  ['a 500 after 180 s', FAILURES[1], 20_000]
])('%s while the app stalls once a minute: the stalls are not counted, and forget nothing', async (_n, f, stall) => {
  const r = setup()
  r.say('work')
  let awakeMs = 0
  while (!r.ends()) {
    const run = r.runs.length
    for (let ms = 0; ms < f.runMs; ms += MIN) { await awake(MIN); awakeMs += MIN; asleep(stall) }
    r.die(f.why)
    while (r.runs.length === run && !r.ends()) await awake(500)
    expect(awakeMs).toBeLessThanOrEqual((f.name === 'silent' ? 40 : 10) * MIN)
  }
  expect(r.drawn().at(-1)).toMatch(/[Pp]aused after .* kept/)
})
it('a stall is not counted as waiting', async () => {
  const r = setup()
  r.say('work')
  for (let i = 0; i < 4; i++) { await awake(MIN); asleep(50_000) }
  r.die(FAILURES[0].why)
  await awake(4000)
  expect([r.runs.length, r.ends()]).toEqual([2, 0])
})
it('a night with short wakes in it is no waiting either', async () => {
  const r = setup()
  r.say('work')
  r.die(RESET)
  await awake(2000)
  for (let i = 0; i < 8; i++) { asleep(60 * MIN); await awake(45_000) }
  r.die(RESET)
  await awake(4000)
  expect([r.runs.length, r.ends()]).toEqual([3, 0])
})
it('failures far apart with work between them do not add up, but their number ends it', async () => {
  const r = setup()
  r.say('work')
  let runs = 0
  while (!r.ends() && runs++ < 40) {
    r.text(`step ${runs}`)
    await awake(100_000)
    r.die(E500)
    await awake(31_000)
  }
  expect(r.runs).toHaveLength(11)
  expect(r.drawn().at(-1)).toMatch(/Paused after ten automatic retries/)
})
it('a "Trying again" is not left above a pause for another reason', async () => {
  const r = setup()
  r.say('work')
  r.die(RESET)
  await awake(2000)
  for (let i = 0; i < 12 && !r.ends(); i++) { r.die('API Error: 529 Overloaded'); await awake(31_000) }
  expect(r.drawn()).toEqual(['work', 'Connection to Claude dropped.', expect.stringContaining('Reconnecting'), expect.stringContaining('Paused after')])
  r.say('more')
  await awake(0)
  r.answer(['work', 'more'])
  expect(r.log.filter((e) => e.offline === false)).toEqual([])
})

/** A process that will not end, until `gone()`. */
function stuck(pid: number) {
  let there = true
  vi.spyOn(process, 'kill').mockImplementation(() => { if (there) return true; throw Object.assign(new Error('gone'), { code: 'ESRCH' }) })
  const r = setup({ pid, ends: () => new Promise((ok) => setTimeout(() => ok(!there), 5000)) })
  return { r, gone: () => { there = false } }
}
const block = async (r: R): Promise<void> => {
  r.say('ONE')
  r.die(RESET)
  await awake(1000)
  r.say('TWO')
  await awake(9000)
  r.say('THREE')
  await awake(6000)
}
const STUCK = expect.stringContaining('has not stopped')
it('a block that is over: no line still says it goes on', async () => {
  const { r, gone } = stuck(5001)
  await block(r)
  expect(r.drawn()).toEqual(['ONE', 'Connection to Claude dropped.', 'TWO', STUCK, 'THREE', STUCK])
  gone()
  await awake(RECHECK_MS + 6000)
  expect(r.given()).toEqual(['ONE', 'TWO', 'THREE'])
  expect(r.drawn().slice(3)).toEqual(['The previous agent process has stopped.', 'THREE', 'The previous agent process has stopped. Carrying on with your messages.'])
  r.answer(['ONE', 'TWO', 'THREE'])
  expect(r.drawn()).toEqual(['ONE', 'Connection to Claude dropped.', 'TWO', 'The previous agent process has stopped.', 'THREE', 'Connection restored after 1 try. Carrying on.'])
  expect(r.log.filter((e) => 'noticeId' in e && !e.noticeId)).toEqual([])
})
it('a block that is over, and the connection still fails: the newest line says so', async () => {
  const { r, gone } = stuck(5002)
  await block(r)
  gone()
  await awake(RECHECK_MS + 6000)
  r.die(RESET)
  expect(r.drawn().at(-1)).toMatch(/Trying again \(2 tries\)/)
  expect(r.drawn().join()).not.toContain('has not stopped')
})
it('a block that a new start of the chat finds over: the old lines are put right too', async () => {
  const { r, gone } = stuck(5003)
  await block(r)
  r.proxy.kill()
  gone()
  r.reopen()
  r.say('FOUR')
  await awake(6000)
  expect(r.given()).toEqual(['FOUR'])
  expect(r.drawn().join()).not.toContain('has not stopped')
})
it('stopped by the person while blocked: the line is put right and nothing starts', async () => {
  const { r, gone } = stuck(5004)
  await block(r)
  r.proxy.interrupt()
  gone()
  await awake(RECHECK_MS + 6000)
  expect(r.runs).toHaveLength(1)
  expect(r.drawn().at(-1)).toBe('The previous agent process has stopped.')
})
