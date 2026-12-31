import { expect, it } from 'vitest'
import { APP_GRACE_MS, SPAN_SLACK_MS, SimAppCleanup, couldInstall, knownStarts, type AgentSpan, type AppCleanupDeps } from './sim-app-cleanup-core'

/** An app whose agent is not known stays while anybody it may belong to is active. */
const U = '00000000-0000-4000-8000-00000000FA4E' // made up: no such device
const app = (id: string): Record<string, string> => ({ ApplicationType: 'User', CFBundleIdentifier: id, Bundle: `file:///${id}/1` })
interface Fake { now: number; removed: string[]; apps: Record<string, unknown>; saved: string; active: string[]; cleaner: SimAppCleanup; look(): Promise<string[]> }
function make(saved?: string, ids = ['a.app', 'a.xctrunner'], deps: Partial<AppCleanupDeps> = {}): Fake {
  const f = { now: 10 * APP_GRACE_MS, removed: [] as string[], saved: '', active: ['A'], apps: Object.fromEntries(ids.map((i) => [i, app(i)])) as Record<string, unknown> }
  const cleaner = new SimAppCleanup({
    now: () => f.now, unused: async () => true, unclaimed: () => true, waiting: () => [], log: () => undefined,
    active: (c) => f.active.includes(c), about: () => [...f.active], saveApps: (j) => { f.saved = j },
    simctl: async (args) => {
      if (args[0] === 'listapps') return JSON.stringify(f.apps)
      f.removed.push(args[2])
      delete f.apps[args[2]]
      return ''
    }, ...deps
  }, [], saved)
  return Object.assign(f, { cleaner, look: () => cleaner.sweep({ udid: U, shared: true, booted: true }) })
}
const rec = (x: unknown): string => JSON.stringify({ [U]: x })
const good = { had: [], apps: { 'a.app': ['file:///a.app/1', 0, ['A'], true], 'a.xctrunner': ['file:///a.xctrunner/1', 0, ['A'], true] } }
const bad = (entry: unknown): string => rec({ had: [], apps: { 'a.app': entry, 'a.xctrunner': entry } })

it.each([
  ['good', rec(good)], ['none, the first start of this version', undefined], ['cut off', rec(good).slice(0, -9)],
  ['null', 'null'], ['a list', '[]'], ['a number', '3'], ['device null', rec(null)], ['no list of who had it', rec({ apps: good.apps })],
  ['no owners', bad(['file:///a.app/1', 0])], ['owners a string', bad(['file:///a.app/1', 0, 'A', true])],
  ['no time', bad(['file:///a.app/1', 'x', [], true])], ['an app null', bad(null)]
])('record: %s. Apps stay while the agent is active, and go once it is done', async (_name, saved) => {
  const f = make(saved)
  await f.look()
  f.now += APP_GRACE_MS + 1
  await f.look()
  expect(f.removed).toEqual([])
  f.active = []
  await f.look()
  f.now += APP_GRACE_MS + 1
  await f.look()
  expect(f.removed.sort()).toEqual(['a.app', 'a.xctrunner'])
})
it('one bad entry does not cost the good ones their owner', async () => {
  const f = make(rec({ had: [], apps: { ...good.apps, 'a.app': 7 } }), undefined, { about: () => [] })
  await f.look()
  expect(JSON.parse(f.saved)[U].apps['a.xctrunner']).toEqual(good.apps['a.xctrunner'])
})
it('an app nobody claimed the device for may be of any active agent', async () => {
  const f = make(undefined, [])
  await f.look()
  f.apps['a.xctrunner'] = app('a.xctrunner')
  await f.look()
  f.now += APP_GRACE_MS + 1
  await f.look()
  expect(f.removed).toEqual([])
})
it('who is active cannot be told: nothing goes and nothing is written down', async () => {
  let known = false
  const f = make(undefined, undefined, { about: () => (known ? [] : null), active: () => false })
  f.cleaner.used(U, 'A')
  f.cleaner.released(U, 'A')
  f.now += APP_GRACE_MS
  await f.look()
  expect(f.removed).toEqual([])
  expect(JSON.parse(f.saved)[U]).toEqual({ had: ['A'] })
  known = true
  await f.look()
  expect(f.removed).toEqual(['a.xctrunner'])
})
it('Superagent stops in the middle of a look: both who had it before and who came during it are kept', async () => {
  let hang = false
  const f: Fake = make(undefined, [], { simctl: async () => (hang ? new Promise<string>(() => undefined) : JSON.stringify(f.apps)) })
  await f.look()
  f.cleaner.used(U, 'A')
  f.cleaner.released(U, 'A')
  f.now += 60_000
  hang = true
  void f.look()
  await new Promise((r) => setTimeout(r, 5))
  f.cleaner.used(U, 'B')
  expect(JSON.parse(f.saved)[U].had).toEqual(['A', 'B'])
})
it('who comes during a look is still a possible owner at the next one', async () => {
  let release: () => void = () => undefined
  let hold = false
  const f: Fake = make(undefined, [], {
    about: () => [],
    simctl: async (args) => {
      if (args[0] !== 'listapps') {
        f.removed.push(args[2])
        return ''
      }
      const answer = JSON.stringify(f.apps)
      if (hold) await new Promise<void>((r) => { release = r })
      return answer
    }
  })
  await f.look()
  hold = true
  const look = f.look()
  await new Promise((r) => setTimeout(r, 5))
  f.cleaner.used(U, 'A')
  release()
  await look
  hold = false
  f.apps['a.xctrunner'] = app('a.xctrunner')
  f.cleaner.released(U, 'A')
  f.now += 60_000
  await f.look()
  expect(f.removed).toEqual([])
})

const DAY = 24 * 60 * 60_000
/** The app was installed on day 21. */
const installed = 21 * DAY
it.each<[string, AgentSpan | undefined, boolean]>([
  ['its last turn was before', { began: DAY, last: installed - DAY }, false],
  ['it began after', { began: installed + DAY, last: null }, false],
  ['it worked then', { began: DAY, last: installed + 5 * DAY }, true],
  ['a step of its last turn ran on a little', { began: DAY, last: installed - SPAN_SLACK_MS + 1 }, true],
  ['its start is not known', { began: null, last: installed + DAY }, true],
  ['its last turn is not known', { began: DAY, last: null }, true],
  ['nothing about it is known', undefined, true]
])('an old app of unknown owner: %s', async (_name, span, owner) => {
  expect(couldInstall(span, installed)).toBe(owner)
  expect(couldInstall(span, null)).toBe(true)
  // It waits for the person all the time, without a limit.
  const f = make(undefined, undefined, { installedAt: async () => installed, spans: () => new Map(span && [['A', span]]) })
  await f.look()
  f.now += APP_GRACE_MS + 1
  await f.look()
  expect(f.removed.sort()).toEqual(owner ? [] : ['a.app', 'a.xctrunner'])
})
it.each<[string, AppCleanupDeps['installedAt']]>([['null', async () => null], ['a failed look', () => Promise.reject(new Error('x'))]])(
  'when it was installed is not known (%s): everybody active may own it', async (_name, installedAt) => {
    const f = make(undefined, undefined, { installedAt, spans: () => new Map([['A', { began: DAY, last: DAY }]]) })
    await f.look()
    f.now += APP_GRACE_MS + 1
    await f.look()
    expect(f.removed).toEqual([])
  }
)
it('each app has its own possible owners', async () => {
  const f = make(undefined, undefined, {
    installedAt: async (b) => (b.includes('xctrunner') ? DAY : installed),
    spans: () => new Map([['A', { began: 10 * DAY, last: null }]])
  })
  await f.look()
  f.now += APP_GRACE_MS + 1
  await f.look()
  expect(f.removed).toEqual(['a.xctrunner'])
})
it('a chat that seems to begin after one made later was cleared: its start is not known', () => {
  const starts = knownStarts([{ id: 'a', first: 1 }, { id: 'cleared', first: 9 }, { id: 'none', first: null }, { id: 'b', first: 5 }, { id: 'c', first: 7 }])
  expect([...starts].sort()).toEqual([['a', 1], ['b', 5], ['c', 7]])
})
it('an agent on record as having had the device always counts, whatever its times say', async () => {
  const f = make(undefined, undefined, { installedAt: async () => installed, spans: () => new Map([['A', { began: installed + DAY, last: null }]]) })
  f.cleaner.used(U, 'A')
  f.cleaner.released(U, 'A')
  f.now += 60_000
  await f.look()
  f.now += APP_GRACE_MS + 1
  await f.look()
  expect(f.removed).toEqual([])
})
it.each<[string, AppCleanupDeps['changedAt'], boolean]>([
  ['changed after the agent began', async () => installed + 3 * DAY, true],
  ['last changed before it began', async () => installed + DAY, false],
  ['not known', async () => null, true],
  ['a failed look', () => Promise.reject(new Error('x')), true]
])('a newer build may be in the old folder: %s', async (_name, changedAt, owner) => {
  const f = make(undefined, undefined, { installedAt: async () => installed, changedAt, spans: () => new Map([['A', { began: installed + 2 * DAY, last: installed + 4 * DAY }]]) })
  await f.look()
  f.now += APP_GRACE_MS + 1
  await f.look()
  expect(f.removed.sort()).toEqual(owner ? [] : ['a.app', 'a.xctrunner'])
})
