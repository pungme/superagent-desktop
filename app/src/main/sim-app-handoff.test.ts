/* eslint-disable @typescript-eslint/explicit-function-return-type -- local test fixtures */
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
  simulatorsByChat: () => new Map([['mine', '00000000-0000-4000-8000-00000000FA4E']]),
  knownDeviceNames: () => new Map()
}))
import { simulatorBeforeShell } from './sim-guard'
const U = '00000000-0000-4000-8000-00000000FA4E' // made up: no such device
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
it('blocks only what drives the device, and names the one step out', async () => {
  quarantined()
  const run = (command: string): Promise<string | null> => simulatorBeforeShell('Bash', { command }, 'mine')
  for (const command of ['cat Sources/Foo.swift', 'git diff src/app.js', 'npx vitest run a.test.js', 'make lint',
    'python3 tools/x.py', `grep -r ${U} notes.sh`, `git log -S${U} -- run.py`, 'xcodebuild build -scheme A',
    `xcrun simctl shutdown ${U} && xcrun simctl boot ${U}`])
    expect(await run(command), command).toBeNull()
  for (const command of [`./run.sh ${U}`, `UDID=${U}; xcrun simctl install $UDID A.app`, `bash -c 'xcrun simctl launch ${U} a.b'`,
    `xcrun simctl shutdown ${U} && xcrun simctl boot ${U} && xcrun simctl install ${U} A.app`,
    `cd ios && xcodebuild test -scheme A -destination id=${U}`, 'maestro test flow.yaml'])
    expect(await run(command), command).toContain(`call the sim_boot tool with ${U}`)
})
it('warns once about a script it cannot judge, and anew when the device is blocked anew', async () => {
  const run = (command: string): Promise<string | null> => simulatorBeforeShell('Bash', { command }, 'mine')
  quarantined()
  expect(await run('./ios-run.sh')).toContain('said once')
  expect(await run('./ios-run.sh')).toBeNull()
  expect(await run('npx expo run:ios')).toContain('said once') // another command, its own warning
  expect(await run('timeout 600 xcodebuild test -scheme A')).toContain('sim_boot')
  await starting(U, async () => undefined)
  expect(await run('./ios-run.sh')).toBeNull()
  quarantined()
  expect(await run('./ios-run.sh')).toContain('said once')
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
