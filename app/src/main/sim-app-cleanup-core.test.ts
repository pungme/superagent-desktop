import { describe, expect, it, vi } from 'vitest'
import { APP_GRACE_MS, SimAppCleanup } from './sim-app-cleanup-core'
import { SimOwners } from './sim-owners'
import { onSimAppUse } from './sim-app-activity'

const U = 'D3ACAEA0-8250-470C-AE50-432B0C6E4EE2'
const device = { udid: U, shared: true, booted: true }
const user = (id: string) => ({ ApplicationType: 'User', CFBundleIdentifier: id })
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
    f.time(2 * APP_GRACE_MS)
    expect(await f.cleaner.sweep(device)).toHaveLength(6)
  })

  it('two simultaneous handoffs cancel the inventory and the first claimant wins', async () => {
    const f = fixture()
    let finish!: (value: string) => void
    f.simctl.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const owners = new SimOwners()
    onSimAppUse((u) => f.cleaner.used(u))
    const pending = f.cleaner.sweep(device)
    await vi.waitFor(() => expect(f.simctl).toHaveBeenCalledTimes(1))
    expect(owners.claim('first', U)).toBe(true)
    expect(owners.claim('second', U)).toBe(false)
    finish(JSON.stringify(f.apps))
    expect(await pending).toEqual([])
    expect(f.simctl).toHaveBeenCalledTimes(1)
    onSimAppUse(() => undefined)
  })

  it('cancels an in-flight child on claim without waiting for it', async () => {
    const f = fixture()
    f.simctl.mockImplementationOnce(async () => JSON.stringify(f.apps))
    f.simctl.mockImplementationOnce((_args, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('killed')), { once: true })
    }))
    const pending = f.cleaner.sweep(device)
    await vi.waitFor(() => expect(f.simctl).toHaveBeenCalledTimes(2))
    f.cleaner.used(U)
    expect(await pending).toEqual([])
    expect(f.simctl).toHaveBeenCalledTimes(2)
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
