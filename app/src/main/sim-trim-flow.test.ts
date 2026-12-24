import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** The clean-up of a grown simulator, with simctl, ps and the claims made up: what it reaches, and what it must not. */
const IPAD = '22222222-2222-4222-8222-222222222222'
const PHONE = '33333333-3333-4333-8333-333333333333'
const h = vi.hoisted(() => ({
  devices: [] as { udid: string; name: string; state: string; dataPathSize: number }[],
  holder: {} as Record<string, string>,
  ps: '',
  appOpen: false,
  taken: [] as string[],
  shut: [] as string[],
  lists: 0,
  emptying: undefined as undefined | Promise<void>,
  onList: undefined as undefined | ((n: number) => void),
  kv: new Map<string, string>()
}))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, dialog: {}, BrowserWindow: {} }))
vi.mock('child_process', async () => {
  const { promisify } = await import('util')
  const execFile = (): void => undefined
  ;(execFile as unknown as Record<symbol, unknown>)[promisify.custom] = async (cmd: string, args: string[]) => {
    if (cmd === 'pgrep') {
      if (h.appOpen) return { stdout: '1' }
      throw Object.assign(new Error(), { code: 1 })
    }
    if (cmd === 'ps') return { stdout: h.ps }
    if (args[2] === 'devicetypes') return { stdout: JSON.stringify({ devicetypes: [{ name: 'iPhone 17 Pro' }, { name: 'iPhone 17' }] }) }
    if (args[1] === 'list') {
      h.onList?.(++h.lists)
      return { stdout: JSON.stringify({ devices: { ios: h.devices } }) }
    }
    if (args[1] === 'shutdown') {
      h.shut.push(args[2])
      h.devices = h.devices.map((d) => (d.udid === args[2] ? { ...d, state: 'Shutdown' } : d))
      return { stdout: '' }
    }
    throw new Error(`unexpected ${cmd} ${args.join(' ')}`)
  }
  return { execFile }
})
vi.mock('./store', () => ({
  kvGet: (k: string) => h.kv.get(k) ?? null,
  kvSet: (k: string, v: string) => h.kv.set(k, v),
  getChat: () => undefined,
  getDb: () => undefined
}))
vi.mock('./simulator', () => ({
  chatHoldingSimulator: (u: string, except?: string | null) => (h.holder[u] && h.holder[u] !== except ? h.holder[u] : null),
  chatsOnSimulator: () => [],
  openSimulators: () => [],
  isMirroring: () => false,
  releaseSimulatorHelpers: () => undefined,
  releaseSimulatorClaims: () => undefined,
  simOwners: { entries: () => [] }
}))
vi.mock('./health', () => ({ healthLog: () => undefined }))
vi.mock('./conductor-load', () => ({ loadSample: () => ({}) }))
vi.mock('./sim-trim', () => ({
  takeOut: (u: string) => {
    h.taken.push(u)
    h.devices = h.devices.map((d) => (d.udid === u ? { ...d, dataPathSize: 5e9 } : d))
    return '/trash'
  },
  emptyTrash: async () => {
    await h.emptying
    return 44e9
  },
  emptyLeftTrash: async () => undefined,
  trimmableBytes: async () => 16e9
}))
const { aboutToStart, starting } = await import('./sim-gate')
const { setSimAgentProbe, simulatorsToAsk, switchOffAndClear, trimSimulators } = await import('./sim-cleanup')

let clock = Date.now()
afterAll(() => void vi.useRealTimers())
beforeEach(() => {
  // Each test an hour later: what the last one announced is over.
  vi.useFakeTimers({ now: (clock += 3_600_000), toFake: ['Date'] })
  h.devices = [
    { udid: IPAD, name: 'iPad Pro 11-inch (M5)', state: 'Shutdown', dataPathSize: 60e9 },
    { udid: PHONE, name: 'iPhone 17', state: 'Shutdown', dataPathSize: 38e9 }
  ]
  h.holder = {}
  h.ps = ''
  h.appOpen = false
  h.taken = []
  h.shut = []
  h.lists = 0
  h.onList = undefined
  h.emptying = undefined
  setSimAgentProbe(() => false)
  h.kv.clear()
  h.kv.set('cleanup.mode', 'auto')
})

describe('clearing grown simulators', () => {
  it('clears the free ones, says what it freed, and does not repeat it', async () => {
    const r = await trimSimulators('auto')
    expect(h.taken).toEqual([IPAD, PHONE])
    expect(r).toEqual({ names: ['iPad Pro 11-inch (M5)', 'iPhone 17'], freedBytes: 88e9 })
    h.devices[0].dataPathSize = 60e9
    expect((await trimSimulators('auto')).names).toEqual([])
  })
  it('leaves one that is held, on, or named by a running test', async () => {
    h.holder = { [IPAD]: 'chat-1' }
    h.ps = `/usr/bin/xcodebuild test -destination id=${PHONE}\n`
    await trimSimulators('manual')
    h.ps = ''
    h.devices[1].state = 'Booted'
    await trimSimulators('low-disk')
    expect(h.taken).toEqual([])
  })
  it('looks again right before: one that booted meanwhile is left', async () => {
    h.onList = (n) => {
      if (n === 2) h.devices = h.devices.map((d) => ({ ...d, state: 'Booting' }))
    }
    await trimSimulators('auto')
    expect(h.taken).toEqual([])
  })
  it('does nothing while Simulator.app is open', async () => {
    h.appOpen = true
    await trimSimulators('manual')
    expect(h.taken).toEqual([])
  })
  it('off with the simulator clean-up switch, except on the person’s click', async () => {
    h.kv.set('sim.autoClean', '0')
    await trimSimulators('low-disk')
    expect(h.taken).toEqual([])
    await trimSimulators('manual')
    expect(h.taken).toHaveLength(2)
  })
})

describe('before a yes to the clean-up agent, or with it off', () => {
  it('nothing is cleared, whoever asks', async () => {
    for (const mode of [null, 'off']) {
      h.kv.delete('cleanup.mode')
      if (mode) h.kv.set('cleanup.mode', mode)
      for (const why of ['auto', 'low-disk', 'manual'] as const) await trimSimulators(why)
      await trimSimulators('auto', { udid: IPAD, chatId: 'a' })
    }
    expect(h.taken).toEqual([])
    h.kv.set('cleanup.mode', 'ask')
    await trimSimulators('auto')
    expect(h.taken).toHaveLength(2)
  })
})

describe('at the end of a turn', () => {
  it('clears that one device although its own agent still has it, and no other', async () => {
    h.holder = { [IPAD]: 'mine' }
    expect((await trimSimulators('auto', { udid: IPAD, chatId: 'mine' })).names).toEqual(['iPad Pro 11-inch (M5)'])
    expect(h.taken).toEqual([IPAD])
  })
  it('not when another agent has it or it is on again', async () => {
    h.holder = { [IPAD]: 'other' }
    await trimSimulators('auto', { udid: IPAD, chatId: 'mine' })
    h.holder = {}
    h.devices[0].state = 'Booted'
    await trimSimulators('auto', { udid: IPAD, chatId: 'mine' })
    expect(h.taken).toEqual([])
  })
})

describe('nobody starts or takes a device halfway through the move', () => {
  const turnEnd = (): ReturnType<typeof trimSimulators> => trimSimulators('auto', { udid: IPAD, chatId: 'mine' })
  it('answers after the move, before the deleting, so the claim is not held for that', async () => {
    let done = (): void => undefined
    h.emptying = new Promise((r) => (done = r))
    expect((await turnEnd()).names).toEqual(['iPad Pro 11-inch (M5)'])
    expect(h.taken).toEqual([IPAD])
    done()
  })
  it('a start that comes during the last look, from the app or an agent’s shell, waits for the move', async () => {
    const seen: string[] = []
    const starts: Promise<unknown>[] = []
    h.onList = (n) => {
      if (n !== 2) return
      starts.push(starting(IPAD.toLowerCase(), async () => void seen.push(`app start, moved: ${h.taken.length}`)))
      starts.push(aboutToStart([PHONE, IPAD]).then(() => void seen.push(`shell start, moved: ${h.taken.length}`)))
    }
    await turnEnd()
    await Promise.all(starts)
    expect(seen.sort()).toEqual(['app start, moved: 1', 'shell start, moved: 1'])
  })
  it('one that is being started, or about to be by a shell command, is left', async () => {
    let up = (): void => undefined
    const boot = starting(IPAD, () => new Promise<void>((r) => (up = r)))
    await turnEnd()
    up()
    await boot
    await aboutToStart([IPAD])
    await turnEnd()
    expect(h.taken).toEqual([])
    vi.setSystemTime(Date.now() + 61_000)
    await turnEnd()
    expect(h.taken).toEqual([IPAD])
  })
  it('left when its agent’s next turn started, or another agent took it, during the look', async () => {
    h.onList = (n) => {
      if (n === 2) setSimAgentProbe((c) => c === 'mine')
      if (n === 4) h.holder = { [IPAD]: 'other' }
    }
    await turnEnd()
    setSimAgentProbe(() => false)
    await turnEnd()
    expect([h.lists, h.taken]).toEqual([4, []])
  })
})

describe('the person’s "switch off and clear"', () => {
  const PRO = '44444444-4444-4444-8444-444444444444'
  beforeEach(() => {
    h.devices = [
      { udid: PHONE, name: 'iPhone 17', state: 'Booted', dataPathSize: 38e9 },
      { udid: PRO, name: 'iPhone 17 Pro', state: 'Shutdown', dataPathSize: 11e9 },
      { udid: IPAD, name: 'iPad Pro 11-inch (M5)', state: 'Shutdown', dataPathSize: 60e9 }
    ]
  })
  it('offers a large one that is on and unused, and the one outside the pool, which nothing clears by itself', async () => {
    expect((await simulatorsToAsk()).map((s) => [s.name, s.switchOff, s.bytes])).toEqual([
      ['iPhone 17', true, 16e9],
      ['iPhone 17 Pro', false, 16e9]
    ])
    await trimSimulators('auto')
    await trimSimulators('low-disk')
    await trimSimulators('manual')
    expect(new Set(h.taken)).toEqual(new Set([IPAD]))
    expect(h.shut).toEqual([])
  })
  it('switches it off, clears it, and does not offer it again today', async () => {
    expect(await switchOffAndClear(PHONE)).toEqual({ freed: 44e9 })
    expect([h.shut, h.taken]).toEqual([[PHONE], [PHONE]])
    expect((await simulatorsToAsk()).map((s) => s.name)).toEqual(['iPhone 17 Pro'])
  })
  it('refuses one an agent took since the question, without switching it off', async () => {
    h.holder = { [PHONE]: 'chat-1' }
    expect(await switchOffAndClear(PHONE)).toEqual({ refused: 'in use by an agent' })
    expect([h.shut, h.taken]).toEqual([[], []])
  })
  it('does not clear one that was started again right after', async () => {
    h.onList = (n) => {
      if (n === 2) h.devices[0] = { ...h.devices[0], state: 'Booting' }
    }
    expect(await switchOffAndClear(PHONE)).toHaveProperty('refused')
    expect(h.taken).toEqual([])
  })
})
