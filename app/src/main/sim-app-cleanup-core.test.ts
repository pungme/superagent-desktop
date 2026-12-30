/* eslint-disable @typescript-eslint/explicit-function-return-type -- local test fixtures */
import { describe, expect, it, vi } from 'vitest'
import { APP_GRACE_MS, SimAppCleanup } from './sim-app-cleanup-core'
import { SimOwners } from './sim-owners'
import { setSimAppActivity } from './sim-app-activity'

const U = '00000000-0000-4000-8000-00000000FA4E' // made up: no such device
const device = { udid: U, shared: true, booted: true }
const user = (id: string) => ({ ApplicationType: 'User', CFBundleIdentifier: id, Bundle: `file:///container/${id}` })
function fixture() {
  let now = 0
  let free = true
  const apps: Record<string, unknown> = {
    'com.apple.MobileSafari': user('com.apple.MobileSafari'),
    'example.system': { ApplicationType: 'System', CFBundleIdentifier: 'example.system' },
    'example.runner.xctrunner': user('example.runner.xctrunner'),
    ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`example.draft${i}`, user(`example.draft${i}`)])),
    'example.unknown': { CFBundleIdentifier: 'example.unknown' },
    'example.mismatch': user('something.else')
  }
  const simctl = vi.fn(async (args: string[], signal: AbortSignal) => {
    if (signal.aborted) throw new Error('aborted')
    if (args[0] === 'listapps') return JSON.stringify(apps)
    if (args[0] !== 'uninstall' || args[1] !== U) throw new Error('unexpected command')
    delete apps[args[2]]
    return ''
  })
  const log = vi.fn()
  const unused = vi.fn(async () => free)
  const cleaner = new SimAppCleanup({ now: () => now, unused, unclaimed: () => free, simctl, log })
  return { cleaner, apps, simctl, log, unused, time: (n: number) => { now = n }, busy: () => { free = false } }
}

describe('leftover simulator apps', () => {
  it('removes runners immediately and all six duplicate builds only after the grace period', async () => {
    const f = fixture()
    expect(await f.cleaner.sweep(device)).toEqual(['example.runner.xctrunner'])
    f.time(APP_GRACE_MS - 1)
    expect(await f.cleaner.sweep(device)).toEqual([])
    f.time(APP_GRACE_MS)
    expect(await f.cleaner.sweep(device)).toEqual(Array.from({ length: 6 }, (_, i) => `example.draft${i}`))
    expect(Object.keys(f.apps)).toEqual(['com.apple.MobileSafari', 'example.system', 'example.unknown', 'example.mismatch'])
    expect(f.log).toHaveBeenCalledWith(expect.stringContaining('ownership/type unknown'))
  })

  it.each([
    { ...device, shared: false }, // person's simulator / real device / unrecorded name
    { ...device, booted: false }
  ])('does nothing outside a booted shared device: %j', async (d) => {
    const f = fixture()
    expect(await f.cleaner.sweep(d)).toEqual([])
    expect(f.simctl).not.toHaveBeenCalled()
  })

  it.each(['working', 'waiting', 'testing', 'pane open', 'ownership unknown'])('keeps every app when %s', async () => {
    const f = fixture()
    f.busy()
    expect(await f.cleaner.sweep(device)).toEqual([])
    expect(f.simctl).not.toHaveBeenCalled()
  })

  it('restarts the grace period when an agent comes back', async () => {
    const f = fixture()
    await f.cleaner.sweep(device)
    f.time(APP_GRACE_MS)
    f.cleaner.used(U.toLowerCase())
    expect(await f.cleaner.sweep(device)).toEqual([])
    f.time(APP_GRACE_MS + 15_000)
    await f.cleaner.sweep(device)
    f.time(2 * APP_GRACE_MS + 15_000)
    expect(await f.cleaner.sweep(device)).toHaveLength(6)
  })

  it('two simultaneous handoffs cancel the inventory and the first claimant wins', async () => {
    const f = fixture()
    let finish!: (value: string) => void
    f.simctl.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const owners = new SimOwners()
    setSimAppActivity(f.cleaner)
    const pending = f.cleaner.sweep(device)
    await vi.waitFor(() => expect(f.simctl).toHaveBeenCalledTimes(1))
    expect(owners.claim('first', U)).toBe(true)
    expect(owners.claim('second', U)).toBe(false)
    finish(JSON.stringify(f.apps))
    expect(await pending).toEqual([])
    expect(f.simctl).toHaveBeenCalledTimes(1)
    setSimAppActivity(undefined)
  })

  it('waits for one uninstall, then preserves an app installed by the new owner', async () => {
    const f = fixture()
    let finish!: () => void
    const id = 'example.runner.xctrunner'
    f.simctl.mockImplementationOnce(async () => JSON.stringify(f.apps))
    f.simctl.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => { delete f.apps[id]; resolve('') }
    }))
    const sweep = f.cleaner.sweep(device)
    await vi.waitFor(() => expect(f.simctl).toHaveBeenCalledTimes(2))
    setSimAppActivity(f.cleaner)
    const owners = new SimOwners()
    expect(owners.claim('first', U)).toBe(false)
    let handed = false
    const handoff = f.cleaner.beforeUse(U).then(() => {
      expect(owners.claim('first', U)).toBe(true)
      expect(owners.claim('second', U)).toBe(false)
      f.apps[id] = user(id)
      handed = true
    })
    await Promise.resolve()
    expect(handed).toBe(false)
    finish()
    await Promise.all([sweep, handoff])
    expect(f.apps[id]).toEqual(user(id))
    expect(f.simctl).toHaveBeenCalledTimes(2)
    setSimAppActivity(undefined)
  })

  it('an unsettled timeout hands over with a note, fences installs and ignores a late completion', async () => {
    const f = fixture()
    const id = 'example.runner.xctrunner'
    f.simctl.mockImplementationOnce(async () => JSON.stringify(f.apps))
    f.simctl.mockRejectedValueOnce(new Error('uninstall timed out'))
    expect(await f.cleaner.sweep(device)).toEqual([])
    expect(await f.cleaner.beforeUse(U)).toContain('may need installing again')
    expect(f.cleaner.used(U)).toBe(true) // ownership is available
    expect(f.cleaner.installNote(U)).toContain('restart') // new builds cannot race the old request
    delete f.apps[id] // the daemon's OLD uninstall finally completes, after handover
    expect(await f.cleaner.sweep(device)).toEqual([])
    expect(f.cleaner.installNote(U)).toContain('restart')
    f.cleaner.restarted(U) // restart ends the old daemon session before installation is allowed
    expect(f.cleaner.installNote(U)).toBeUndefined()
    f.apps[id] = user(id)
    f.busy()
    expect(await f.cleaner.sweep(device)).toEqual([])
    expect(f.apps[id]).toEqual(user(id))
    expect(f.simctl.mock.calls.filter(([a]) => a[0] === 'uninstall')).toHaveLength(1)
  })

  it('reconciles an uninstall that timed out after removing the app, but pauses cleanup until restart', async () => {
    const f = fixture()
    f.simctl.mockImplementationOnce(async () => JSON.stringify(f.apps))
    f.simctl.mockImplementationOnce(async (args) => { delete f.apps[args[2]]; throw new Error('timeout') })
    expect(await f.cleaner.sweep(device)).toEqual(['example.runner.xctrunner'])
    expect(f.cleaner.note(U)).toBeUndefined() // the app is gone for certain: nothing to tell or to block
    expect(f.cleaner.installNote(U)).toBeUndefined()
    f.time(APP_GRACE_MS)
    expect(await f.cleaner.sweep(device)).toEqual([])
  })

  it('retains quarantine across app restart and failed inventories', async () => {
    const f = fixture()
    const saved: string[][] = []
    const cleaner = new SimAppCleanup({ now: () => 0, unused: async () => true,
      unclaimed: () => true, simctl: f.simctl, log: f.log, saveUncertain: (u) => saved.push(u) })
    f.simctl.mockImplementationOnce(async () => JSON.stringify(f.apps))
    f.simctl.mockRejectedValueOnce(new Error('timeout'))
    f.simctl.mockRejectedValueOnce(new Error('inventory failed'))
    await cleaner.sweep(device)
    expect(saved).toEqual([[U]])
    const restored = new SimAppCleanup({ now: () => 0, unused: async () => true,
      unclaimed: () => true, simctl: f.simctl, log: f.log }, saved[0])
    expect(restored.installNote(U)).toContain('restart')
    expect(await restored.sweep(device)).toEqual([])
  })

  it('an app needs five minutes of its own, and one without a known container always stays', async () => {
    const f = fixture()
    await f.cleaner.sweep(device)
    f.time(APP_GRACE_MS)
    f.apps['person.app'] = user('person.app')
    f.apps['no.container'] = { ApplicationType: 'User', CFBundleIdentifier: 'no.container' }
    expect(await f.cleaner.sweep(device)).not.toContain('person.app')
    f.time(2 * APP_GRACE_MS - 1)
    expect(await f.cleaner.sweep(device)).toEqual([])
    f.time(3 * APP_GRACE_MS)
    expect(await f.cleaner.sweep(device)).toEqual(['person.app'])
    expect(f.apps['no.container']).toBeDefined()
  })

  it('a device whose uninstall was confirmed is not blocked after Superagent restarts', async () => {
    const f = fixture()
    let saved: string[] = []
    const cleaner = new SimAppCleanup({ now: () => 0, unused: async () => true, unclaimed: () => true,
      simctl: f.simctl, log: f.log, saveUncertain: (u) => { saved = u } })
    f.simctl.mockImplementationOnce(async () => JSON.stringify(f.apps))
    f.simctl.mockImplementationOnce(async (args) => { delete f.apps[args[2]]; throw new Error('timeout') })
    await cleaner.sweep(device)
    expect(saved).toEqual([])
  })

  it('does not overlap two sweeps', async () => {
    const f = fixture()
    let finish!: (value: string) => void
    f.simctl.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const first = f.cleaner.sweep(device)
    await vi.waitFor(() => expect(f.simctl).toHaveBeenCalledTimes(1))
    expect(await f.cleaner.sweep(device)).toEqual([])
    finish('{}')
    await first
    expect(f.simctl).toHaveBeenCalledTimes(1)
  })

  it('checks use again after inventory and before every uninstall', async () => {
    const f = fixture()
    f.simctl.mockImplementationOnce(async () => { f.busy(); return JSON.stringify(f.apps) })
    expect(await f.cleaner.sweep(device)).toEqual([])
    expect(f.simctl).toHaveBeenCalledTimes(1)
  })

  it.each(['invalid', '[]', 'null'])('keeps everything when inventory is %s', async (raw) => {
    const f = fixture()
    f.simctl.mockResolvedValueOnce(raw)
    expect(await f.cleaner.sweep(device)).toEqual([])
    expect(f.simctl).toHaveBeenCalledTimes(1)
  })

  it('simctl failure keeps the remaining apps and allows a later retry', async () => {
    const f = fixture()
    f.simctl.mockRejectedValueOnce(new Error('simctl failed'))
    expect(await f.cleaner.sweep(device)).toEqual([])
    expect(await f.cleaner.sweep(device)).toEqual(['example.runner.xctrunner'])
  })
})

describe('known shared pool only', () => {
  it('selects only the three recorded canonical devices, never private devices or real phones', async () => {
    const { sharedAppDevices } = await import('./sim-app-cleanup-core')
    const devices = [
      { udid: 'PHONE', name: 'iPhone 17', state: 'Booted' },
      { udid: 'IPAD', name: 'iPad Pro 11-inch (M5)', state: 'Booted' },
      { udid: 'DUO', name: 'iPhone Duo', state: 'Shutdown' },
      { udid: 'PRIVATE', name: 'My iPad', state: 'Booted' },
      { udid: 'REAL', name: 'Jane’s iPhone', state: 'Connected' },
      { udid: 'EXTRA', name: 'iPhone 17 (2)', state: 'Shutdown' }
    ]
    expect(sharedAppDevices(devices, new Set(devices.map((d) => d.udid))).map((d) => d.udid))
      .toEqual(['PHONE', 'IPAD', 'DUO'])
    expect(sharedAppDevices(devices, new Set())).toEqual([])
    expect(sharedAppDevices([...devices, { ...devices[0], udid: 'UNCERTAIN' }], new Set(['PHONE'])))
      .toEqual([])
  })
})
