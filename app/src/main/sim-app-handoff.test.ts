import { afterEach, expect, it, vi } from 'vitest'
import { SimAppCleanup } from './sim-app-cleanup-core'
import { setSimAppActivity, simAppInstallNote } from './sim-app-activity'
import { starting, onStarting } from './sim-gate'

vi.mock('./store', () => ({ getChat: () => null }))
vi.mock('./sim-handoff', () => ({ simulatorWentOn: async () => null }))
vi.mock('./simulator', () => ({
  chatHoldingSimulator: () => null,
  noteSimulatorUsed: () => undefined,
  touchSimulator: () => undefined,
  simulatorsByChat: () => new Map(),
  knownDeviceNames: () => new Map()
}))
import { simulatorBeforeShell } from './sim-guard'
const U = 'D3ACAEA0-8250-470C-AE50-432B0C6E4EE2'
afterEach(() => { setSimAppActivity(undefined); onStarting(null) })
function quarantined() {
  const cleaner = new SimAppCleanup({ now: Date.now, unused: async () => true,
    unclaimed: () => true, simctl: async () => '{}', log: () => undefined }, [U])
  setSimAppActivity(cleaner)
  return cleaner
}
it('requires restart before a new shell install or test after an unsettled uninstall', async () => {
  quarantined()
  for (const command of [`xcrun simctl install ${U} New.app`, `xcodebuild test -destination id=${U}`, `./run.sh ${U}`]) {
    expect(await simulatorBeforeShell('Bash', { command }, 'new-agent')).toContain('restart')
  }
  expect(await simulatorBeforeShell('Bash', { command: `xcrun simctl shutdown ${U}` }, 'new-agent')).toBeNull()
  expect(await simulatorBeforeShell('Bash', { command: `xcrun simctl boot ${U}` }, 'new-agent')).toBeNull()
})
it('only a successful new boot lifts quarantine; already booted does not', async () => {
  quarantined()
  await expect(starting(U, async () => { throw new Error('current state: Booted') })).rejects.toThrow('Booted')
  expect(simAppInstallNote(U)).toContain('restart')
  await starting(U, async () => undefined)
  expect(simAppInstallNote(U)).toBeUndefined()
  expect(await simulatorBeforeShell('Bash', { command: `xcrun simctl install ${U} New.app` }, 'new-agent')).toBeNull()
})
it('a newly queued agent prevents dispatch even when the asynchronous unused probe just said yes', async () => {
  let waiting = false
  const simctl = vi.fn(async () => {
    waiting = true
    return JSON.stringify({ 'example.runner.xctrunner': { ApplicationType: 'User', CFBundleIdentifier: 'example.runner.xctrunner' } })
  })
  const cleaner = new SimAppCleanup({ now: Date.now, unused: async () => true,
    unclaimed: () => !waiting, simctl, log: () => undefined })
  expect(await cleaner.sweep({ udid: U, shared: true, booted: true })).toEqual([])
  expect(simctl).toHaveBeenCalledTimes(1)
})

it('preserves main’s pre-boot lightening hook and clears quarantine only after boot succeeds', async () => {
  quarantined()
  const order: string[] = []
  onStarting(async () => { order.push('lighten'); expect(simAppInstallNote(U)).toContain('restart') })
  await starting(U, async () => { order.push('boot'); expect(simAppInstallNote(U)).toContain('restart') })
  expect(order).toEqual(['lighten', 'boot'])
  expect(simAppInstallNote(U)).toBeUndefined()
})
