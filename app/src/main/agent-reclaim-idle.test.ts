import { EventEmitter } from 'events'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'

/** What is kept and what may go, through the real wiring: `ps`, `lsof` and `kill` are made up, so nothing real is touched. */
const S = 'Wed Dec 23 21:24:02 2026'
const h = vi.hoisted(() => ({
  ps: [] as { pid: number; ppid: number; args: string; mb: number }[],
  cwd: {} as Record<number, string>,
  listen: {} as Record<number, number>,
  fail: '',
  conns: 'p1\nn127.0.0.1:1->127.0.0.1:2\n',
  background: 0,
  mode: null as string | null,
  locales: {} as Record<string, string>,
  memory: { availableMb: 20_000, pressure: 'normal' }
}))
vi.mock('child_process', () => ({
  execFile: (cmd: string, args: string[], o: { env: Record<string, string> }, cb: (e: object | null, out: string) => void) => {
    h.locales[cmd] = o.env.LC_ALL
    const a = args.join(' ')
    // Cut off after a first, true line.
    if (h.fail && a.includes(h.fail)) return cb({ killed: true, signal: 'SIGTERM' }, 'p1\nn127.0.0.1:1->127.0.0.1:2\n')
    if (cmd === '/bin/ps')
      return cb(null, h.ps.map((p) => `${p.pid} ${p.ppid} ${S} 0.0 ${p.mb * 1024} 0:07.00 10:00:00 ${p.args}`).join('\n'))
    if (a.includes('cwd')) return cb(null, Object.entries(h.cwd).map(([p, d]) => `p${p}\nn${d}`).join('\n'))
    if (a.includes('LISTEN')) return cb(null, Object.entries(h.listen).map(([p, d]) => `p${p}\nn127.0.0.1:${d}`).join('\n'))
    if (a.includes('ESTABLISHED')) return cb(null, h.conns)
    return cb(null, '')
  }
}))
vi.mock('./agent', () => ({ agentBus: { emit: () => true }, agentPidsOf: () => [], listSessions: () => [] }))
vi.mock('./companion/reaper', () => ({ backgroundOfChat: () => h.background }))
vi.mock('./governor', () => ({ gate: { stateOf: () => null } }))
vi.mock('./store', () => ({ kvGet: (k: string) => (k === 'cleanup.mode' ? h.mode : null), chatCwd: () => null, getDb: () => ({ prepare: () => ({ get: () => undefined }) }) }))
vi.mock('./conductor-load', () => ({ macMemory: () => h.memory }))
vi.mock('./health', () => ({ healthLog: () => undefined }))
vi.mock('./simulator', () => ({ simOwners: { entries: () => [] } }))
const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)

const env = { ...process.env }
delete process.env.VITEST
for (const k of Object.keys(process.env)) if (k.startsWith('COVE_')) delete process.env[k]
vi.useFakeTimers({ now: 1_800_000_000_000 })
const { autoStopIdle, looseProcesses, startReclaim, stopLoose } = await import('./agent-reclaim')
const r = startReclaim(new EventEmitter(), { generating: () => false, approvalOpen: () => false, shutSims: async () => 0, openPorts: () => new Set() })!
Object.assign(process.env, env)
afterAll(() => {
  vi.useRealTimers()
  kill.mockRestore()
})

const EMU = { pid: 40, ppid: 1, args: 'node /x/.bin/firebase emulators:start --only firestore', mb: 100 }
const VITE = { pid: 60, ppid: 1, args: 'node /x/node_modules/.bin/vite', mb: 900 }
const pass = (min: number): void => void vi.setSystemTime(Date.now() + min * 60_000)
const names = async (): Promise<string[]> => (await looseProcesses()).filter((p) => p.idle).map((p) => p.id.split('@')[0])

beforeEach(async () => {
  h.ps = []
  await looseProcesses() // forget the last test's clocks
  h.cwd = { 40: '/x/p/.superagent/page', 60: '/x/p/.worktrees/wt-1' }
  h.listen = { 40: 8591, 60: 5173 }
  h.background = 0
  h.fail = ''
  kill.mockReset().mockImplementation(() => true)
  h.memory = { availableMb: 20_000, pressure: 'normal' }
  h.conns = 'p1\nn127.0.0.1:1->127.0.0.1:2\n'
})

it('a dev server gets 30 minutes, and 10 only while memory is short', async () => {
  h.ps = [VITE]
  await names()
  pass(11)
  expect(await names()).toEqual([])
  h.memory = { availableMb: 20_000, pressure: 'critical' }
  expect(await names()).toEqual(['60'])
  h.memory = { availableMb: 20_000, pressure: 'normal' }
  pass(20)
  expect(await names()).toEqual(['60'])
})

it('a dev server with a page open is not stopped, not even offered', async () => {
  h.ps = [VITE]
  await names()
  pass(31)
  h.conns = 'p60\nn127.0.0.1:5173->127.0.0.1:61000\n'
  expect(await looseProcesses()).toEqual([])
  expect(await stopLoose(`60@${S}`, true)).toBeNull()
  expect(kill).not.toHaveBeenCalled()
})

it('what a waiting agent waits on is kept between its turns; without a task it may go', async () => {
  h.ps = [EMU]
  r._ledger.claim('chat-1', [{ pid: 40, start: S, args: EMU.args }] as never)
  await names()
  pass(60)
  h.background = 1
  expect(await names()).toEqual([])
  h.background = 0
  expect(await names()).toEqual(['40'])
  expect(kill).not.toHaveBeenCalled()
})

/** The person, 2026-12-24: "Yes, always stop them", asked whether this should wait for the clean-up setting. */
it.each([null, 'off', 'ask', 'auto'])('a forgotten emulator is stopped whatever the clean-up setting (%s)', async (mode) => {
  h.mode = mode
  h.ps = [{ ...EMU, pid: 41 }]
  h.cwd = { 41: '/x/p/.superagent/page' }
  h.listen = { 41: 8591 }
  kill.mockImplementation((pid) => {
    h.ps = h.ps.filter((p) => p.pid !== pid)
    return true
  })
  await names()
  pass(29)
  await autoStopIdle()
  expect(kill).not.toHaveBeenCalled()
  pass(2)
  const stop = autoStopIdle()
  await vi.advanceTimersByTimeAsync(3000)
  await stop
  expect(kill.mock.calls).toEqual([[41, 'SIGTERM']])
})

it.each(['ESTABLISHED', 'LISTEN'])('nothing is stopped or offered when lsof was cut off (%s)', async (what) => {
  h.ps = [{ ...EMU, pid: 42 }, VITE]
  h.cwd = { 42: '/x/p/.superagent/page', 60: '/x/p/.worktrees/wt-1' }
  await names()
  pass(60)
  h.fail = what
  await autoStopIdle()
  expect(await looseProcesses()).toEqual([])
  expect(await stopLoose(`60@${S}`, true)).toBeNull()
  expect(kill).not.toHaveBeenCalled()
  h.fail = ''
  expect((await names()).sort()).toEqual(['42', '60'])
})

it('asks lsof for readable names', () => {
  expect(h.locales['/usr/sbin/lsof']).toBe('en_US.UTF-8')
  expect(h.locales['/bin/ps']).toBe('C')
})
