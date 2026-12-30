import { expect, it, vi } from 'vitest'
import { APP_GRACE_MS, SimAppCleanup } from './sim-app-cleanup-core'

/* eslint-disable @typescript-eslint/explicit-function-return-type -- local test fixtures */
const U = 'FAKE-IPAD'
const app = (id: string, bundle = `file:///old-container/${id}.app`) => ({ ApplicationType: 'User', CFBundleIdentifier: id, Bundle: bundle })
function fixture() {
  const apps: Record<string, ReturnType<typeof app>> = { 'example.app': app('example.app'), 'example.test.xctrunner': app('example.test.xctrunner') }
  let held = false
  let now = 0
  let line: string[] = []
  const removed: string[] = []
  const cleaner = new SimAppCleanup({
    now: () => now,
    unused: async (_u, handoff) => !held && !!handoff, // there is ALWAYS a waiting line
    unclaimed: (_u, handoff) => !held && !!handoff,
    waiting: () => line,
    log: () => undefined,
    simctl: async (args) => {
      if (args[0] === 'listapps') return JSON.stringify(apps)
      expect(args[0]).toBe('uninstall')
      removed.push(args[2]); delete apps[args[2]]; return ''
    }
  })
  return { cleaner, apps, removed, time: (n: number) => { now = n }, hold: () => { held = true }, line: (l: string[]) => { line = l } }
}
it('makes progress through a continuous waiting line, one old app per handover', async () => {
  const f = fixture()
  expect(await f.cleaner.sweep({ udid: U, shared: true, booted: true })).toEqual([])
  await f.cleaner.handoff(U, 'first')
  expect(f.removed).toEqual(['example.test.xctrunner'])
  expect(f.apps['example.app']).toBeDefined()
  f.apps['first.app'] = app('first.app')
  f.cleaner.released(U, 'first')
  await f.cleaner.handoff(U, 'second')
  f.time(APP_GRACE_MS)
  f.cleaner.released(U, 'second')
  await f.cleaner.handoff(U, 'third')
  expect(f.removed).toEqual(['example.test.xctrunner', 'first.app'])
  expect(f.apps['example.app']).toBeDefined() // nobody knows whose: it waits for a quiet device
  f.apps['example.app'] = app('example.app', 'file:///NEW-container/app')
  f.hold()
  await f.cleaner.handoff(U, 'fourth')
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
  delete apps['example.app']
  await cleaner.handoff(U, 'first')
  apps['example.app'] = app('example.app')
  cleaner.released(U, 'first')
  await cleaner.handoff(U, 'second')
  now = APP_GRACE_MS
  cleaner.released(U, 'second')
  await cleaner.handoff(U, 'third')
  expect(removed).toEqual(['example.test.xctrunner'])
  shown = false
  cleaner.released(U, 'third')
  await cleaner.handoff(U, 'fourth')
  expect(removed).toEqual(['example.test.xctrunner', 'example.app'])
})
it('keeps the apps of the next agent and of everyone in line, runners too, through a restart of the device', async () => {
  const f = fixture()
  await f.cleaner.handoff(U, 'b') // the first look: takes the old runner
  f.cleaner.used(U, 'b')
  f.apps['b.app'] = app('b.app')
  f.apps['b.test.xctrunner'] = app('b.test.xctrunner')
  f.line(['a', 'b'])
  f.cleaner.released(U, 'b')
  await f.cleaner.handoff(U, 'a')
  f.cleaner.restarted(U)
  f.time(2 * APP_GRACE_MS)
  f.line(['c', 'b'])
  f.cleaner.released(U, 'a')
  await f.cleaner.handoff(U, 'c')
  f.line(['b'])
  f.cleaner.released(U, 'c')
  await f.cleaner.handoff(U, 'b')
  expect(f.removed).toEqual(['example.test.xctrunner']) // nothing of b's, waiting or next
  f.line([])
  f.cleaner.released(U, 'b')
  await f.cleaner.handoff(U, 'd')
  f.cleaner.released(U, 'd')
  await f.cleaner.handoff(U, 'e')
  expect(f.removed.slice(1).sort()).toEqual(['b.app', 'b.test.xctrunner'])
})
it('gives the device on after fifteen seconds of looking, and sends nothing afterwards', async () => {
  vi.useFakeTimers()
  try {
    const sent: string[] = []
    const cleaner = new SimAppCleanup({
      now: Date.now, unclaimed: () => true, log: () => undefined,
      unused: () => new Promise((r) => setTimeout(() => r(true), 9_000)),
      simctl: async (args) => { sent.push(args[0]); return JSON.stringify({ 'x.xctrunner': app('x.xctrunner') }) }
    })
    let given = false
    void cleaner.handoff(U, 'next').then(() => { given = true })
    await vi.advanceTimersByTimeAsync(14_999)
    expect(given).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(given).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent).toEqual(['listapps'])
  } finally { vi.useRealTimers() }
})
