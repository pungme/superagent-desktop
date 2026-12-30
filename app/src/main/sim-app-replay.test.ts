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
    log: () => undefined,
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
