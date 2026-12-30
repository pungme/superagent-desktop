import { expect, it } from 'vitest'
import { APP_GRACE_MS, SimAppCleanup, type AppCleanupDeps } from './sim-app-cleanup-core'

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
