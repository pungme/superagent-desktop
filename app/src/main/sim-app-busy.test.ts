import { expect, it } from 'vitest'
import { APP_GRACE_MS, SimAppCleanup } from './sim-app-cleanup-core'

/* eslint-disable @typescript-eslint/explicit-function-return-type -- local test fixtures */
const U = 'FAKE-IPAD'
const app = (id: string, bundle = `file:///old-container/${id}.app`) => ({ ApplicationType: 'User', CFBundleIdentifier: id, Bundle: bundle })
function fixture() {
  const apps: Record<string, ReturnType<typeof app>> = { 'example.app': app('example.app'), 'example.test.xctrunner': app('example.test.xctrunner') }
  let held = false
  let now = 0
  const removed: string[] = []
  const cleaner = new SimAppCleanup({
    now: () => now,
    unused: async (_u, handoff) => !held && !!handoff, // there is ALWAYS a waiting line
    unclaimed: (_u, handoff) => !held && !!handoff,
    log: () => undefined,
    simctl: async (args) => {
      if (args[0] === 'listapps') return JSON.stringify(apps)
      expect(args[0]).toBe('uninstall')
      removed.push(args[2]); delete apps[args[2]]; return ''
    }
  })
  return { cleaner, apps, removed, time: (n: number) => { now = n }, hold: () => { held = true } }
}
it('makes progress through a continuous waiting line, one old app per handover', async () => {
  const f = fixture()
  expect(await f.cleaner.sweep({ udid: U, shared: true, booted: true })).toEqual([])
  await f.cleaner.handoff(U, 'first')
  expect(f.removed).toEqual(['example.test.xctrunner'])
  expect(f.apps['example.app']).toBeDefined()
  f.time(APP_GRACE_MS)
  await f.cleaner.handoff(U, 'second')
  expect(f.removed).toEqual(['example.test.xctrunner', 'example.app'])
  f.apps['example.app'] = app('example.app', 'file:///NEW-container/app')
  f.hold()
  await f.cleaner.handoff(U, 'third')
  expect(f.apps['example.app'].Bundle).toContain('NEW-container')
  expect(f.removed).toHaveLength(2)
})
it('does not remove a reinstalled build on the basis of an old snapshot', async () => {
  const f = fixture()
  await f.cleaner.handoff(U, 'first')
  f.time(APP_GRACE_MS)
  f.apps['example.app'] = app('example.app', 'file:///new-container/app')
  await f.cleaner.handoff(U, 'second')
  expect(f.removed).toEqual(['example.test.xctrunner'])
})
it('preserves setup when the same agent returns, and keeps real apps without installation identity', async () => {
  const f = fixture()
  f.cleaner.released(U, 'returning')
  await f.cleaner.handoff(U, 'returning')
  expect(f.removed).toEqual([])
  f.apps['example.app'].Bundle = ''
  await f.cleaner.handoff(U, 'other')
  f.time(APP_GRACE_MS)
  await f.cleaner.handoff(U, 'another')
  expect(f.apps['example.app']).toBeDefined()
})
it('never enters a handover cleanup while a device is still held or in use', async () => {
  const f = fixture(); f.hold()
  await f.cleaner.handoff(U, 'waiting')
  expect(f.removed).toEqual([])
})
it('takes only test runners while a pane still shows the device', async () => {
  const apps: Record<string, unknown> = { 'example.app': app('example.app'), 'example.test.xctrunner': app('example.test.xctrunner') }
  let now = 0
  let shown = true
  const removed: string[] = []
  const cleaner = new SimAppCleanup({
    now: () => now, unused: async () => true, unclaimed: () => true, viewed: () => shown, log: () => undefined,
    simctl: async (args) => {
      if (args[0] === 'listapps') return JSON.stringify(apps)
      removed.push(args[2]); delete apps[args[2]]; return ''
    }
  })
  await cleaner.handoff(U, 'first')
  now = APP_GRACE_MS
  await cleaner.handoff(U, 'second')
  expect(removed).toEqual(['example.test.xctrunner'])
  shown = false
  await cleaner.handoff(U, 'third')
  expect(removed).toEqual(['example.test.xctrunner', 'example.app'])
})
