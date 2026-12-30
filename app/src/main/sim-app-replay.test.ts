/* eslint-disable @typescript-eslint/explicit-function-return-type -- local test fixtures */
/** Opt-in proof: read-only real listapps inventory, exclusively fake simctl mutations. */
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, it } from 'vitest'
import { APP_GRACE_MS, SimAppCleanup } from './sim-app-cleanup-core'

const folder = process.env.SIM_APP_REPLAY
it.skipIf(!folder)('replays the real iPad inventory without invoking simctl', async () => {
  const before = JSON.parse(readFileSync(join(folder!, 'ipad-apps.json'), 'utf8')) as Record<string, Record<string, unknown>>
  const apps = structuredClone(before)
  const removed: string[] = []
  let now = 0
  let busy = true
  const cleaner = new SimAppCleanup({
    now: () => now, unused: async () => !busy, unclaimed: () => !busy,
    log: () => undefined, active: () => false,
    simctl: async (args) => {
      expect(args[1]).toBe('FAKE-IPAD')
      if (args[0] === 'listapps') return JSON.stringify(apps)
      expect(args[0]).toBe('uninstall')
      expect(apps[args[2]].ApplicationType).toBe('User')
      expect(args[2].startsWith('com.apple.')).toBe(false)
      delete apps[args[2]]
      removed.push(args[2])
      return ''
    }
  })
  const device = { udid: 'FAKE-IPAD', booted: true, shared: true }
  expect(await cleaner.sweep(device)).toEqual([]) // the real device is currently held
  expect(apps).toEqual(before)
  busy = false // simulate its future release, not a change to the actual simulator
  const runners = await cleaner.sweep(device)
  expect(runners.every((id) => id.endsWith('.xctrunner'))).toBe(true)
  now = APP_GRACE_MS
  await cleaner.sweep(device)
  const system = Object.keys(before).filter((id) => before[id].ApplicationType === 'System')
  const user = Object.keys(before).filter((id) => before[id].ApplicationType === 'User' && !id.startsWith('com.apple.'))
  expect(removed.sort()).toEqual(user.sort())
  for (const id of system) expect(apps[id]).toEqual(before[id])
  const brief = (values: typeof before) => Object.entries(values).map(([id, app]) => ({
    id, name: app.CFBundleDisplayName ?? app.CFBundleName ?? id, type: app.ApplicationType
  }))
  const result = { source: 'Read-only real iPad inventory; fake simctl only',
    heldRemoved: 0, runnersRemoved: runners.length, totalRemoved: removed.length,
    before: brief(before), after: brief(apps), systemPreserved: system.length }
  writeFileSync(join(folder!, 'replay-result.json'), JSON.stringify(result, null, 2))
  console.log(`Replay: ${user.length} leftover user apps -> 0; ${system.length} system apps preserved; held-device removals = 0`)
})

it.skipIf(!folder)('makes bounded progress on the real inventory with agents always waiting', async () => {
  const before = JSON.parse(readFileSync(join(folder!, 'ipad-apps.json'), 'utf8')) as Record<string, Record<string, unknown>>
  const apps = structuredClone(before)
  const removed: string[] = []
  let now = 0
  let held = false
  const cleaner = new SimAppCleanup({ now: () => now, log: () => undefined, active: () => false,
    unused: async (_u, handoff) => !held && !!handoff,
    unclaimed: (_u, handoff) => !held && !!handoff,
    simctl: async (args) => {
      expect(args[1]).toBe('FAKE-IPAD')
      if (args[0] === 'listapps') return JSON.stringify(apps)
      expect(args[0]).toBe('uninstall')
      expect(apps[args[2]].ApplicationType).toBe('User')
      expect(held).toBe(false)
      removed.push(args[2]); delete apps[args[2]]; return ''
    }
  })
  const users = Object.keys(before).filter((id) => before[id].ApplicationType === 'User' && !id.startsWith('com.apple.'))
  for (let i = 0; i < users.length; i++) {
    const count = removed.length
    await cleaner.handoff('FAKE-IPAD', `next-${i}`)
    expect(removed.length - count).toBeLessThanOrEqual(1)
    held = true
    expect(await cleaner.sweep({ udid: 'FAKE-IPAD', shared: true, booted: true })).toEqual([])
    held = false
    now += APP_GRACE_MS
  }
  // Test runners go; the real apps from before are nobody's we know of and wait for a quiet device.
  expect(removed.sort()).toEqual(users.filter((id) => id.endsWith('.xctrunner')).sort())
  for (const [id, value] of Object.entries(before)) if (value.ApplicationType === 'System') expect(apps[id]).toEqual(value)
  writeFileSync(join(folder!, 'busy-replay-result.json'), JSON.stringify({
    source: 'Read-only real inventory, fake simctl only; continuous waiting line',
    handovers: users.length, removed: removed.length, maximumPerHandover: 1,
    remainingUserApps: Object.values(apps).filter((a) => a.ApplicationType === 'User').length,
    preservedSystemApps: Object.values(apps).filter((a) => a.ApplicationType === 'System').length
  }, null, 2))
})
