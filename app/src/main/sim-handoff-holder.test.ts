/**
 * Who may have a simulator, with the real holderOf / waitForSimulator / freeSimulatorOf and the real reading
 * of `ps`; only simctl, ps, the store and the clock's owners are stand-ins. 2026-12-22: #588 had finished on
 * the iPhone Duo and shut it down, #503 was refused it for 25 minutes and held the iPad #588 waited for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SimOwners } from './sim-owners'

const DUO = 'DDDDDDDD-6FB3-4DB1-A42D-1D79A3CB7D8B'
const IPAD = 'EEEEEEEE-8250-470C-AE50-432B0C6E4EE2'
const world = vi.hoisted(() => ({
  ps: [] as string[],
  busy: new Set<string>(),
  state: {} as Record<string, string>,
  scanFails: false,
  shut: [] as string[],
  trims: [] as string[],
  sharer: null as string | null,
  during: undefined as undefined | (() => Promise<void> | void),
  size: 0,
  warm: false,
  owners: null as unknown as SimOwners
}))
const devices = (): {
  udid: string
  name: string
  state: string
  sizeBytes: number
  lastUsedAt: null
}[] => [
  { udid: DUO, name: 'iPhone Duo', state: world.state[DUO], sizeBytes: 0, lastUsedAt: null },
  {
    udid: IPAD,
    name: 'iPad Pro 11-inch (M5)',
    state: world.state[IPAD],
    sizeBytes: world.size,
    lastUsedAt: null
  }
]

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('./health', () => ({ healthLog: () => undefined }))
vi.mock('./store', () => ({
  getChat: (id: string) => ({ id, title: id }),
  getDb: () => ({ prepare: () => ({ get: (id: string) => ({ title: 'work', t: Number(id) }) }) })
}))
vi.mock('./simulator', () => ({
  bootDevice: async () => undefined,
  chatsOnSimulator: (u: string) => [world.owners.ownerOf(u), world.sharer].filter(Boolean),
  isMirroring: () => false,
  listDevices: async () => [],
  noteSimulatorOpen: () => undefined,
  simForChat: () => null,
  releaseSimulatorClaims: (u: string) => world.owners.forgetDevice(u),
  get simOwners() {
    return world.owners
  }
}))
vi.mock('./sim-cleanup', async () => {
  const { simulatorsNamedByCommands } = await import('../shared/sim-commands')
  return {
    chatFacts: () => ({ closed: false, done: false }),
    clearSimWaiting: () => undefined,
    noteSimWaiting: () => undefined,
    idleRulesOn: () => true,
    isAgentBusy: (c: string) => world.busy.has(c),
    namedByCommands: async (u: string[], off?: Set<string>) =>
      simulatorsNamedByCommands(world.ps, u, off),
    scanSimulators: async () => {
      if (world.scanFails) throw new Error('simctl')
      return devices()
    },
    withWarm: (udids: string[]) => udids,
    leaveWarm: (u: string) => {
      if (world.warm) world.owners.forgetDevice(u)
      return world.warm
    },
    shutDown: async (u: string) => void world.shut.push(u),
    trimSimulators: async (_w: string, t: { udid: string; chatId: string }) => {
      world.trims.push(`${t.udid} for ${t.chatId}, held by ${world.owners.ownerOf(t.udid)}`)
      await world.during?.()
    }
  }
})

import { freeSimulatorOf, holderOf, releaseAtTurnEnd, startSimLine, waitForSimulator } from './sim-handoff'

const duo = { udid: DUO, name: 'iPhone Duo' }
const ipad = { udid: IPAD, name: 'iPad Pro 11-inch (M5)' }
const SIMINPUT = `/Applications/SuperAgent.app/Contents/Resources/siminput --udid ${DUO}`
const test = (u: string): string =>
  `/usr/bin/xcodebuild test -destination platform=iOS Simulator,id=${u}`

beforeEach(() => {
  // Nobody of the test before is still in line.
  startSimLine({ load: () => undefined, save: () => undefined, tell: async () => ({ ok: true }), stopped: () => false })
  world.ps = []
  world.busy = new Set()
  world.state = { [DUO]: 'Booted', [IPAD]: 'Booted' }
  world.scanFails = false
  world.shut = []
  world.trims = []
  world.sharer = null
  world.during = undefined
  world.size = 0
  world.warm = false
  world.owners = new SimOwners()
  world.owners.claim('588', DUO)
  world.owners.claim('503', IPAD)
})

describe('a device that is off and that no command uses is never refused', () => {
  beforeEach(() => {
    world.state[DUO] = 'Shutdown'
    world.ps = [SIMINPUT]
  })
  it('its agent finished, only our own input helper still names it (the 2026-12-22 case)', async () => {
    expect(await waitForSimulator('503', duo)).toMatchObject({
      took: true,
      waitedMs: expect.any(Number)
    })
    expect(world.owners.ownerOf(DUO)).toBeNull()
  })
  it('its agent is mid-turn, so not even then', async () => {
    world.busy.add('588')
    expect((await waitForSimulator('503', duo)).took).toBe(true)
  })
  it('the Conductor may free it', async () => {
    world.busy.add('588')
    expect(await freeSimulatorOf('588')).toEqual({ freed: ['iPhone Duo'], kept: [] })
    expect(world.shut).toEqual([])
  })
  it('but a test starting on it keeps it, and so does a list of devices that could not be read', async () => {
    world.ps = [SIMINPUT, test(DUO)]
    expect((await waitForSimulator('503', duo)).took).toBe(false)
    world.ps = [SIMINPUT]
    world.busy.add('588')
    world.scanFails = true
    expect((await waitForSimulator('503', duo)).took).toBe(false)
  })
})

describe('a device that is on', () => {
  it('is never taken from an agent that works, or whose test runs after its turn', async () => {
    world.busy.add('588')
    expect((await holderOf(DUO, '503'))?.kind).toBe('working')
    world.busy.clear()
    world.ps = [test(DUO)]
    expect((await holderOf(DUO, '503'))?.kind).toBe('testing')
    expect((await waitForSimulator('503', duo)).took).toBe(false)
    expect(world.owners.ownerOf(DUO)).toBe('588')
  })
  it('goes when only our own helper names it', async () => {
    world.ps = [SIMINPUT]
    expect((await holderOf(DUO, '503'))?.kind).toBe('idle')
  })
})

describe('two agents, each holding what the other waits for', () => {
  beforeEach(() => {
    world.busy = new Set(['588', '503'])
    // The real two-minute queue, on a fake clock (a test run otherwise looks once).
    vi.stubEnv('VITEST', '')
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })
  /** Both ask at once; a taker claims the device, as sim_boot does. */
  const both = (): { got: string[] } => {
    const got: string[] = []
    const ask = (chat: string, d: typeof duo): void =>
      void waitForSimulator(chat, d).then((r) => {
        if (r.took && world.owners.claim(chat, d.udid)) got.push(`${chat} ${d.name}`)
      })
    ask('588', ipad)
    ask('503', duo)
    return { got }
  }

  it('one is off (as on 2026-12-22): it is handed over at once', async () => {
    world.state[DUO] = 'Shutdown'
    world.ps = [SIMINPUT]
    const { got } = both()
    await vi.advanceTimersByTimeAsync(100)
    expect(got).toEqual(['503 iPhone Duo'])
  })
  it('both on and idle: exactly one gives way, the other waits its turn', async () => {
    const { got } = both()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(got).toEqual(['503 iPhone Duo'])
    world.busy.delete('503')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(got).toEqual(['503 iPhone Duo', '588 iPad Pro 11-inch (M5)'])
  })
  it('the one that runs a test keeps its device, the idle one gives way', async () => {
    world.ps = [test(DUO)]
    const { got } = both()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(got).toEqual(['588 iPad Pro 11-inch (M5)'])
  })
  it('a holder that waits for somebody else’s device is still working', async () => {
    world.owners.forgetDevice(IPAD)
    world.owners.claim('700', IPAD)
    world.busy.add('700')
    const { got } = both()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(got).toEqual([])
  })
})

describe('a turn ended', () => {
  it('clears a grown device after switching it off and before anybody else can have it', async () => {
    world.size = 57e9
    expect(await releaseAtTurnEnd('503')).toEqual([IPAD])
    expect(world.shut).toEqual([IPAD])
    expect(world.trims).toEqual([`${IPAD} for 503, held by 503`])
    expect(world.owners.ownerOf(IPAD)).toBeNull()
  })
  it('another agent that takes it during the clear keeps it', async () => {
    world.size = 57e9
    world.busy = new Set(['777'])
    let took = false
    world.during = async () => {
      world.state[IPAD] = 'Shutdown'
      took = (await waitForSimulator('777', ipad)).took
      world.owners.claim('777', IPAD) // as sim_boot does next
    }
    expect(await releaseAtTurnEnd('503')).toEqual([])
    expect([took, world.owners.ownerOf(IPAD)]).toEqual([true, '777'])
  })
  it('its own next turn, started during the clear, keeps it, and its other device is left on', async () => {
    world.size = 57e9
    world.owners.forgetDevice(DUO)
    world.owners.claim('503', DUO) // seen to after the iPad
    world.during = () => {
      world.busy.add('503')
      world.owners.claim('503', IPAD)
    }
    expect(await releaseAtTurnEnd('503')).toEqual([])
    expect([world.owners.ownerOf(IPAD), world.owners.ownerOf(DUO)]).toEqual(['503', '503'])
    expect(world.shut).toEqual([IPAD])
  })
  it('another agent that joined it during the clear keeps its place', async () => {
    world.size = 57e9
    world.during = () => {
      world.sharer = '777'
    }
    expect(await releaseAtTurnEnd('503')).toEqual([])
    expect(world.owners.ownerOf(IPAD)).toBe('503')
  })
  it('a next turn that already ended again (its test may still run) keeps it: that turn’s end decides', async () => {
    world.size = 57e9
    world.during = () => {
      world.owners.claim('503', IPAD, Date.now() + 5)
    }
    await releaseAtTurnEnd('503')
    expect(world.owners.ownerOf(IPAD)).toBe('503')
  })
  it('one that may stay on goes to the next agent without a shutdown', async () => {
    world.warm = true
    expect(await releaseAtTurnEnd('503')).toEqual([IPAD])
    expect([world.shut, world.owners.ownerOf(IPAD)]).toEqual([[], null])
    expect((await waitForSimulator('777', ipad)).took).toBe(true)
  })
  it('leaves a small one as it is', async () => {
    await releaseAtTurnEnd('503')
    expect(world.trims).toEqual([])
  })
})
