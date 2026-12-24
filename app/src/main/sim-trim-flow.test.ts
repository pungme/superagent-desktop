import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The clean-up of a grown simulator, with simctl, ps and the claims made up: what it reaches, and what it must not. */
const IPAD = '22222222-2222-4222-8222-222222222222'
const PHONE = '33333333-3333-4333-8333-333333333333'
const h = vi.hoisted(() => ({
  devices: [] as { udid: string; name: string; state: string; dataPathSize: number }[],
  holder: {} as Record<string, string>,
  ps: '',
  appOpen: false,
  taken: [] as string[],
  lists: 0,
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
  chatHoldingSimulator: (u: string) => h.holder[u] ?? null,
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
  emptyTrash: async () => 44e9
}))
const { trimSimulators } = await import('./sim-cleanup')

beforeEach(() => {
  h.devices = [
    { udid: IPAD, name: 'iPad Pro 11-inch (M5)', state: 'Shutdown', dataPathSize: 60e9 },
    { udid: PHONE, name: 'iPhone 17', state: 'Shutdown', dataPathSize: 38e9 }
  ]
  h.holder = {}
  h.ps = ''
  h.appOpen = false
  h.taken = []
  h.lists = 0
  h.onList = undefined
  h.kv.clear()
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
