import { expect, it, vi } from 'vitest'
import { APP_GRACE_MS, SimAppCleanup, type AppCleanupDeps } from './sim-app-cleanup-core'

/* eslint-disable @typescript-eslint/explicit-function-return-type -- local test fixtures */
const U = 'FAKE-IPAD'
const app = (id: string, bundle = `file:///old-container/${id}.app`) => ({ ApplicationType: 'User', CFBundleIdentifier: id, Bundle: bundle })
function fixture() {
  const apps: Record<string, ReturnType<typeof app>> = { 'example.app': app('example.app'), 'example.test.xctrunner': app('example.test.xctrunner') }
  let held = false
  let now = 0
  let line: string[] = []
  const working = new Set<string>()
  const removed: string[] = []
  const cleaner = new SimAppCleanup({
    now: () => now,
    unused: async (_u, handoff) => !held && !!handoff, // there is ALWAYS a waiting line
    unclaimed: (_u, handoff) => !held && !!handoff,
    waiting: () => line,
    active: (c) => working.has(c),
    log: () => undefined,
    simctl: async (args) => {
      if (args[0] === 'listapps') return JSON.stringify(apps)
      expect(args[0]).toBe('uninstall')
      removed.push(args[2]); delete apps[args[2]]; return ''
    }
  })
  return { cleaner, apps, removed, time: (n: number) => { now = n }, working, hold: () => { held = true }, line: (l: string[]) => { line = l } }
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
    now: () => now, unused: async () => true, unclaimed: () => true, viewed: () => shown, active: () => false, log: () => undefined,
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

/** From the second review (2026-12-31): a device that is free for both paths, whose apps have agents. */
function owned(deps: Partial<AppCleanupDeps> = {}, saved?: string, apps: Record<string, ReturnType<typeof app>> = {}) {
  const f = { now: 0, removed: [] as string[], apps }
  const cleaner = new SimAppCleanup({
    now: () => f.now, unused: async () => true, unclaimed: () => true, waiting: () => [], log: () => undefined,
    simctl: async (args) => {
      if (args[0] === 'listapps') return JSON.stringify(f.apps)
      f.removed.push(args[2]); delete f.apps[args[2]]; return ''
    },
    ...deps
  }, [], saved)
  return Object.assign(f, { cleaner, look: () => cleaner.sweep({ udid: U, shared: true, booted: true }) })
}
it.each([
  ['works', () => true, 0],
  ['cannot be asked', undefined, 0],
  ['is finished', () => false, 2]
])('at handovers and on a quiet device, the agent whose apps they are %s', async (_what, active, gone) => {
  for (const quiet of [true, false]) {
    const f = owned({ active })
    await f.look()
    f.now = 20_000
    f.cleaner.used(U, 'a')
    f.apps['a.app'] = app('a.app')
    f.apps['a.xctrunner'] = app('a.xctrunner')
    f.cleaner.released(U, 'a')
    f.now = 40_000
    for (let i = 0; i < 4; i++) {
      if (quiet) await f.look()
      else await f.cleaner.handoff(U, `next-${i}`)
      f.now += APP_GRACE_MS
    }
    expect(f.removed, quiet ? 'quiet' : 'handover').toHaveLength(gone)
  }
})
it('the first look: a runner stays while somebody else waits, and an unknown app may be of anyone about', async () => {
  let line = ['a']
  const working = new Set(['a'])
  const f = owned({ waiting: () => line, active: (c) => working.has(c) }, undefined,
    { 'x.xctrunner': app('x.xctrunner'), 'x.app': app('x.app') })
  f.cleaner.released(U, 'h')
  await f.cleaner.handoff(U, 'b')
  line = []
  f.now = 2 * APP_GRACE_MS
  await f.cleaner.handoff(U, 'c')
  await f.look()
  expect(f.removed).toEqual([]) // a may own them, and works
  working.clear()
  await f.cleaner.handoff(U, 'd')
  f.now = 4 * APP_GRACE_MS
  await f.cleaner.handoff(U, 'e')
  expect(f.removed).toEqual(['x.xctrunner']) // whose the app is was never certain: not between two agents
  await f.look()
  f.now = 5 * APP_GRACE_MS
  await f.look()
  expect(f.removed).toEqual(['x.xctrunner', 'x.app'])
})
it('a restart of Superagent forgets neither whose an app is nor who had the device since', async () => {
  let saved = ''
  const before = owned({ saveApps: (json) => { saved = json } })
  await before.look()
  before.cleaner.used(U, 'a')
  before.apps['a.app'] = app('a.app')
  before.cleaner.released(U, 'a')
  await before.cleaner.handoff(U, 'b')
  before.cleaner.used(U, 'b')
  before.apps['b.app'] = app('b.app') // not looked at yet
  const working = new Set(['a', 'b'])
  const after = owned({ active: (c) => working.has(c) }, saved, before.apps)
  after.now = 9 * APP_GRACE_MS
  after.cleaner.released(U, 'c')
  await after.cleaner.handoff(U, 'd')
  for (let i = 0; i < 3; i++) {
    after.now += APP_GRACE_MS
    await after.look()
  }
  expect(after.removed).toEqual([])
  working.delete('a')
  await after.look()
  expect(after.removed).toEqual(['a.app'])
})
it('a broken record of owners counts as none', async () => {
  const f = owned({}, '{"broken', { 'x.app': app('x.app') })
  await f.look()
  expect(f.removed).toEqual([])
})
