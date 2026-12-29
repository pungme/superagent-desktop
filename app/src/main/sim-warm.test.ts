import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The real sim-cleanup and sim-warm; only simctl, ps, the store and who holds what are stand-ins. */
const A = 'AAAAAAAA-0000-0000-0000-000000000001'
const B = 'BBBBBBBB-0000-0000-0000-000000000002'
const h = vi.hoisted(() => ({
  kv: new Map<string, string>(),
  state: {} as Record<string, string>,
  size: 1e9,
  owner: {} as Record<string, string | undefined>,
  busy: new Set<string>(),
  mirrored: new Set<string>(),
  ps: '',
  macBusy: false,
  shut: [] as string[],
  apps: '',
  ended: [] as string[]
}))
vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined },
  dialog: {},
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('child_process', async () => {
  const { promisify } = await import('util')
  const execFile = (): void => undefined
  ;(execFile as unknown as Record<symbol, unknown>)[promisify.custom] = async (
    cmd: string,
    args: string[]
  ) => {
    if (cmd === 'pgrep') throw Object.assign(new Error('none'), { code: 1 })
    if (cmd === 'ps') return { stdout: h.ps, stderr: '' }
    if (args[1] === 'shutdown') {
      h.shut.push(args[2])
      h.state[args[2]] = 'Shutdown'
    }
    if (args[1] === 'spawn') {
      await new Promise((r) => setTimeout(r, 5))
      return { stdout: h.apps, stderr: '' }
    }
    if (args[1] === 'terminate') {
      h.ended.push(args[3])
      if (args[3].endsWith('.stuck')) throw new Error('would not end')
    }
    const list = Object.entries(h.state).map(([udid, state]) => ({
      udid,
      name: udid[0],
      state,
      dataPathSize: h.size
    }))
    return { stdout: JSON.stringify({ devices: { iOS: list } }), stderr: '' }
  }
  return { execFile }
})
vi.mock('./store', () => ({
  kvGet: (k: string) => h.kv.get(k) ?? null,
  kvSet: (k: string, v: string) => void h.kv.set(k, v),
  getChat: (id: string) => ({ id, title: id, updatedAt: 0 }),
  getDb: () => ({ prepare: () => ({ get: () => undefined, all: () => [] }) })
}))
vi.mock('./simulator', () => ({
  chatHoldingSimulator: (u: string) => h.owner[u] ?? null,
  chatsOnSimulator: (u: string) => (h.owner[u] ? [h.owner[u]] : []),
  isMirroring: (u: string) => h.mirrored.has(u),
  openSimulators: () => [],
  releaseSimulatorClaims: (u: string) => void delete h.owner[u],
  releaseSimulatorHelpers: () => undefined,
  simOwners: { entries: () => [], ownerOf: (u: string) => h.owner[u] ?? null }
}))
vi.mock('./conductor-load', async (real) => ({
  ...(await real<typeof import('./conductor-load')>()),
  loadSample: () => ({ load1: 1, cores: 10, busy: h.macBusy })
}))
vi.mock('./health', () => ({ healthLog: () => undefined }))

const {
  makeRoomForBoot,
  setSimAgentProbe,
  shutDownAllSimulators,
  shutDownSimulatorsOf,
  sleepIdleSimulators
} = await import('./sim-cleanup')
const { SIM_WARM_MS, WARM_MAX_BYTES, warmSimulators } = await import('./sim-warm')
const warmSimulator = (): { udid: string; since: number } | null => warmSimulators().at(-1) ?? null
/** Room for one left on, not two. */
const someMemory = (): void => void vi.stubEnv('COVE_E2E_FREEMEM', '12000')
setSimAgentProbe((c) => h.busy.has(c))

beforeEach(async () => {
  vi.unstubAllEnvs()
  // The look for left apps of the test before (it is not waited for) is over.
  await new Promise((r) => setTimeout(r, 15))
  h.kv.clear()
  h.state = { [A]: 'Booted', [B]: 'Shutdown' }
  h.owner = { [A]: 'one' }
  h.size = 1e9
  h.busy.clear()
  h.mirrored.clear()
  h.ps = ''
  h.macBusy = false
  h.shut = []
  h.apps = ''
  h.ended = []
})

describe('a finished agent leaves its simulator on', () => {
  it('sim_shutdown_all lets go of it, and it is off after ten minutes without use', async () => {
    h.busy.add('one') // it calls the tool mid-turn
    expect(await shutDownAllSimulators('one')).toEqual({ done: [], skipped: [], kept: ['A'] })
    expect(h.owner[A]).toBeUndefined()
    const since = warmSimulator()!.since
    expect(await sleepIdleSimulators(since + SIM_WARM_MS - 1)).toEqual([])
    expect(await sleepIdleSimulators(since + SIM_WARM_MS)).toEqual([A])
    expect(warmSimulator()).toBeNull()
  })
  it('asked twice it still stays on', async () => {
    await shutDownAllSimulators('one')
    expect((await shutDownAllSimulators('two')).kept).toEqual(['A'])
    expect(h.shut).toEqual([])
  })
  it('a closed conversation leaves it on too', async () => {
    expect(await shutDownSimulatorsOf('one')).toEqual([A])
    expect(h.shut).toEqual([])
    expect(warmSimulator()?.udid).toBe(A)
  })
  it('an agent that takes it over ends the wait', async () => {
    await shutDownSimulatorsOf('one')
    h.owner[A] = 'two'
    h.busy.add('two')
    expect(await sleepIdleSimulators(Date.now() + 10 * SIM_WARM_MS)).toEqual([])
    expect(warmSimulator()).toBeNull()
  })
  it('a test on it or a pane showing it starts the ten minutes again', async () => {
    await shutDownSimulatorsOf('one')
    const later = Date.now() + 2 * SIM_WARM_MS
    h.ps = `/usr/bin/xcodebuild test -destination platform=iOS Simulator,id=${A}`
    expect(await sleepIdleSimulators(later)).toEqual([])
    h.ps = ''
    h.mirrored.add(A)
    expect(await sleepIdleSimulators(later + SIM_WARM_MS)).toEqual([])
    h.mirrored.clear()
    expect(await sleepIdleSimulators(later + 2 * SIM_WARM_MS)).toEqual([A])
  })
  it('another device boots beside it, but takes its place when memory is short', async () => {
    await shutDownSimulatorsOf('one')
    await makeRoomForBoot(B, 'two')
    expect(h.shut).toEqual([])
    vi.stubEnv('COVE_E2E_FREEMEM', '3000')
    await makeRoomForBoot(B, 'two')
    vi.unstubAllEnvs()
    expect(h.shut).toEqual([A])
  })
  it('it also takes its place while the Mac is busy', async () => {
    await shutDownSimulatorsOf('one')
    h.macBusy = true
    await makeRoomForBoot(B, 'two')
    expect(h.shut).toEqual([A])
  })
  it('little memory, one at a time: the next one left on takes its place', async () => {
    someMemory()
    h.state[B] = 'Booted'
    h.owner[B] = 'two'
    await shutDownSimulatorsOf('one')
    expect(h.shut).toEqual([])
    await shutDownSimulatorsOf('two')
    expect(h.shut).toEqual([A])
    expect(warmSimulator()?.udid).toBe(B)
  })
  it('one a test runs on is not turned off for the next: that one goes instead', async () => {
    someMemory()
    h.state[B] = 'Booted'
    h.owner[B] = 'two'
    await shutDownSimulatorsOf('one')
    h.ps = `/usr/bin/xcodebuild test -destination platform=iOS Simulator,id=${A}`
    await shutDownSimulatorsOf('two')
    expect(h.shut).toEqual([B])
    expect(warmSimulator()?.udid).toBe(A)
  })
  it('nor when an agent turns off all of its own', async () => {
    someMemory()
    h.state[B] = 'Booted'
    h.owner[B] = 'two'
    await shutDownSimulatorsOf('one')
    h.ps = `/usr/bin/xcodebuild test -destination platform=iOS Simulator,id=${A}`
    expect((await shutDownAllSimulators('two')).done).toEqual(['B'])
    expect(h.shut).toEqual([B])
  })
  it('with memory to spare two stay on, each for its own ten minutes, and a third takes the oldest place', async () => {
    const C = 'CCCCCCCC-0000-0000-0000-000000000003'
    h.state = { [A]: 'Booted', [B]: 'Booted', [C]: 'Booted' }
    h.owner = { [A]: 'one', [B]: 'two', [C]: 'three' }
    h.busy.add('three')
    await shutDownSimulatorsOf('one')
    await new Promise((r) => setTimeout(r, 5))
    await shutDownSimulatorsOf('two')
    expect(h.shut).toEqual([])
    expect(warmSimulators().map((w) => w.udid)).toEqual([A, B])
    expect((await shutDownAllSimulators('four')).done).toEqual([])
    h.busy.clear()
    await new Promise((r) => setTimeout(r, 5))
    await shutDownSimulatorsOf('three')
    await vi.waitFor(() => expect(warmSimulators().map((w) => w.udid)).toEqual([B, C]))
    expect(h.shut).toEqual([A])
    const [b, c] = warmSimulators()
    expect(await sleepIdleSimulators(b.since + SIM_WARM_MS)).toEqual([B])
    expect(await sleepIdleSimulators(c.since + SIM_WARM_MS)).toEqual([C])
  })
  it('two left on: a boot on a busy Mac turns both off', async () => {
    h.state[B] = 'Booted'
    h.owner[B] = 'two'
    await shutDownSimulatorsOf('one')
    await shutDownSimulatorsOf('two')
    h.macBusy = true
    h.state['CCCCCCCC-0000-0000-0000-000000000003'] = 'Shutdown'
    await makeRoomForBoot('CCCCCCCC-0000-0000-0000-000000000003', 'three')
    expect(h.shut.sort()).toEqual([A, B])
  })
  it('one kept by an older version is still known', () => {
    h.kv.set('sim.warm', JSON.stringify({ udid: A, since: 5 }))
    expect(warmSimulators()).toEqual([{ udid: A, since: 5 }])
  })
  it('the last agent\'s app is ended, Apple\'s own are not', async () => {
    h.apps =
      '-\t0\tcom.apple.SpringBoard\n' +
      '412\t0\tUIKitApplication:com.apple.mobilesafari[1f2e][rb-legacy]\n' +
      '413\t0\tUIKitApplication:com.example.shop-app[9a0b][rb-legacy]\n'
    await shutDownSimulatorsOf('one')
    await vi.waitFor(() => expect(h.ended).toEqual(['com.example.shop-app']))
  })
  it('one app that will not end does not leave the others running', async () => {
    h.apps =
      '413\t0\tUIKitApplication:com.example.stuck[9a0b][rb-legacy]\n' +
      '414\t0\tUIKitApplication:com.example.app[9a0c][rb-legacy]\n'
    await shutDownSimulatorsOf('one')
    await vi.waitFor(() => expect(h.ended).toEqual(['com.example.stuck', 'com.example.app']))
  })
  it('never ends an app once the next agent has the simulator', async () => {
    h.apps = '413\t0\tUIKitApplication:com.example.app[9a0b][rb-legacy]\n'
    await shutDownSimulatorsOf('one')
    h.owner[A] = 'two'
    await new Promise((r) => setTimeout(r, 20))
    expect(h.ended).toEqual([])
  })
  it('never turns off one an agent took over since', async () => {
    h.state[B] = 'Booted'
    h.owner[B] = 'two'
    await shutDownSimulatorsOf('one')
    h.owner[A] = 'three'
    await shutDownSimulatorsOf('two')
    expect(h.shut).toEqual([])
  })
})

describe('turned off as before', () => {
  it('when the person asked', async () => {
    expect(await shutDownAllSimulators('one', true)).toEqual({ done: ['A'], skipped: [], kept: [] })
  })
  it('a second one of the same agent', async () => {
    h.state[B] = 'Booted'
    h.owner[B] = 'one'
    expect(await shutDownAllSimulators('one')).toEqual({ done: ['B'], skipped: [], kept: ['A'] })
  })
  it('when it grew too large, or its clean-up is switched off', async () => {
    h.size = WARM_MAX_BYTES
    await shutDownSimulatorsOf('one')
    expect(h.shut).toEqual([A])
    h.state[A] = 'Booted'
    h.owner[A] = 'one'
    h.size = 1e9
    h.kv.set('sim.autoClean', '0')
    await shutDownAllSimulators('one')
    expect(h.shut).toEqual([A, A])
  })
  it('when the Mac is short of memory, and a warm one goes at the next look', async () => {
    vi.stubEnv('COVE_E2E_FREEMEM', '3000')
    await shutDownSimulatorsOf('one')
    expect(h.shut).toEqual([A])
    h.state[A] = 'Booted'
    h.owner[A] = 'one'
    vi.stubEnv('COVE_E2E_FREEMEM', '9000')
    await shutDownSimulatorsOf('one')
    expect(h.shut).toEqual([A])
    vi.stubEnv('COVE_E2E_MEMPRESSURE', '2')
    expect(await sleepIdleSimulators()).toEqual([A])
    vi.unstubAllEnvs()
  })
  it('never keeps nor times out one nobody owns', async () => {
    h.owner = {}
    expect(await sleepIdleSimulators(Date.now() + 10 * SIM_WARM_MS)).toEqual([])
    expect((await shutDownAllSimulators('one')).done).toEqual(['A'])
  })
})
