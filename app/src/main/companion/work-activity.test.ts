import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const h = vi.hoisted(() => ({
  busy: [] as [string, string][],
  gates: new Set<string>(),
  secret: new Set<string>(),
  workers: new Set<string>(),
  kv: new Map<string, string>(),
  busyHeard: [] as (() => void)[]
}))
vi.mock('electron', () => ({ powerMonitor: { on: () => undefined } }))
vi.mock('../hooks', () => ({
  hasPendingGate: (c: string) => h.gates.has(c),
  hookBus: { on: () => undefined }
}))
vi.mock('../conductor-store', () => ({
  conductorOfWorker: (_: unknown, c: string) => (h.workers.has(c) ? 'w' : null)
}))
vi.mock('../store', () => ({
  getDb: () => ({}),
  isIncognitoChat: (c: string) => h.secret.has(c),
  kvGet: (k: string) => h.kv.get(k),
  kvSet: (k: string, v: string) => void h.kv.set(k, v),
  kvDel: (k: string) => void h.kv.delete(k)
}))
vi.mock('./log', () => ({
  generatingChats: () => h.busy,
  logBus: { on: (_: string, f: () => void) => void h.busyHeard.push(f) }
}))
vi.mock('../conductor-tools', () => ({
  conductorOverview: () => [],
  conductorStateFor: () => null
}))
vi.mock('./devices', () => ({ listDevices: () => [{ id: 'p1' }] }))
vi.mock('./identity', () => ({ protect: (b: Buffer) => b, unprotect: (b: Buffer) => b }))
vi.mock('../util', () => ({ conductorChangedStamp: () => 0 }))

import {
  openWork,
  sealWork,
  WORK,
  WorkActivity,
  type WorkCount,
  type WorkPush,
  type WorkRegistration
} from './work-activity'
import { countWork, startWorkActivity, workActivityRpc } from './work-activity-live'
import { isMainOwnedKey } from '../../shared/kv-owned'

const key = Buffer.alloc(32, 7)
const phone = {
  device: 'p1',
  token: 'ab'.repeat(40),
  env: 'production' as const,
  key: key.toString('base64')
}
const MIN = 60_000

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function setup(saved: WorkRegistration[] = []) {
  const s = {
    now: 1_900_000_000_000,
    count: { needsYou: 0, working: 3, ready: 1, chat: 'c1' } as WorkCount,
    up: true,
    paired: true,
    sent: [] as WorkPush[],
    kept: [] as WorkRegistration[]
  }
  const w = new WorkActivity(
    {
      count: () => s.count,
      push: (p) => (s.up ? (s.sent.push(p), true) : false),
      paired: () => s.paired,
      save: (r) => void (s.kept = r),
      now: () => s.now
    },
    saved
  )
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  const aps = (i = -1) =>
    s.sent.at(i)!.payload.aps as Record<string, never> & {
      event: string
      'content-state': { sealed: string }
      'stale-date': number
    }
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  const last = () => openWork(key, aps()['content-state'].sealed)!
  return { s, w, aps, last }
}

describe('Live Activity from the Mac', () => {
  it('working: says it at once, then only a heartbeat, with since and an end to its word', () => {
    const { s, w, aps, last } = setup()
    const t0 = s.now
    w.register(phone)
    expect(last()).toMatchObject({
      working: 3,
      ready: 1,
      needsYou: 0,
      since: t0,
      at: t0,
      until: t0 + WORK.freshMs
    })
    expect(s.sent[0]).toMatchObject({ pushType: 'liveactivity', priority: 10, token: phone.token })
    expect(aps()['stale-date']).toBe(Math.floor((t0 + WORK.freshMs) / 1000))
    w.register(phone) // the phone repeats it at every sync
    s.now += MIN
    w.look()
    expect(s.sent).toHaveLength(1)
    s.now = t0 + WORK.heartbeatMs
    w.look()
    expect(s.sent).toHaveLength(2)
    expect(s.sent[1].priority).toBe(5)
    expect(last()).toMatchObject({ since: t0, at: s.now })
  })

  it('needs you goes out at once; a changed number waits its turn', () => {
    const { s, w, last } = setup()
    w.register(phone)
    s.now += 5_000
    s.count = { ...s.count, working: 2 }
    w.look()
    expect(s.sent).toHaveLength(1)
    s.count = { needsYou: 1, working: 2, ready: 1, chat: 'c9', request: 'r1' }
    w.look()
    expect(last()).toMatchObject({ needsYou: 1, working: 2, chat: 'c9', request: 'r1' })
    expect(s.sent[1].priority).toBe(10)
  })

  it.each([
    // The same question flickering: a few pushes. A new question each time: one more for each, at the
    // priority that has no budget at Apple.
    ['the same question', (): string => 'r', 120],
    ['a new question each time', (t: number): string => `r${t}`, 370]
  ])(
    'back and forth between working and needs you (%s): needs you never waits',
    (_, request, most) => {
      const { s, w, last } = setup()
      const busy = { needsYou: 0, working: 1, ready: 0, chat: 'c1' }
      s.count = busy
      w.register(phone)
      for (let t = 0; t < 720; t++) {
        s.now += 5_000
        s.count = t % 2 ? busy : { ...busy, needsYou: 1, working: 0, request: request(t) }
        w.look()
        if (t % 2 === 0) expect(last()).toMatchObject({ needsYou: 1, request: request(t) })
      }
      expect(s.sent.filter((p) => p.priority === 10).length).toBeLessThanOrEqual(120)
      expect(s.sent.length).toBeLessThanOrEqual(most)
    }
  )

  it('answered: "working" follows within the gap, the newest state, without being asked again', () => {
    const { s, w, last } = setup()
    w.register(phone)
    s.now += MIN
    s.count = { needsYou: 1, working: 0, ready: 0, chat: 'c1', request: 'r1' }
    w.look()
    s.now += 5_000
    s.count = { needsYou: 0, working: 1, ready: 0, chat: 'c1' }
    expect(w.look()).toBe(true) // held, and it says so
    expect(last().needsYou).toBe(1)
    s.count = { needsYou: 0, working: 2, ready: 0, chat: 'c1' }
    s.now += WORK.moveGapMs - 5_000
    expect(w.look()).toBe(false)
    expect(last()).toMatchObject({ needsYou: 0, working: 2 })
    // A second agent that needs you is new too.
    s.count = { needsYou: 1, working: 1, ready: 0, chat: 'c1', request: 'r2' }
    s.now += 5_000
    w.look()
    s.count = { needsYou: 2, working: 0, ready: 0, chat: 'c1', request: 'r2' }
    s.now += 5_000
    w.look()
    expect(last().needsYou).toBe(2)
    expect(s.sent.at(-1)!.priority).toBe(10)
    // Quiet for longer than the gap: a change goes out at once.
    s.now += WORK.moveGapMs
    s.count = { needsYou: 0, working: 1, ready: 0, chat: 'c1' }
    w.look()
    expect(last()).toMatchObject({ needsYou: 0, working: 1 })
  })

  it('another agent asks right after an answer: a tap opens its request', () => {
    const { s, w, last } = setup()
    s.count = { needsYou: 1, working: 1, ready: 0, chat: 'a', request: 'ra' }
    w.register(phone)
    s.now += 5_000
    s.count = { needsYou: 0, working: 2, ready: 0, chat: 'a' }
    w.look()
    s.now += 5_000
    s.count = { needsYou: 1, working: 1, ready: 0, chat: 'b', request: 'rb' }
    w.look()
    expect(last()).toMatchObject({ needsYou: 1, chat: 'b', request: 'rb' })
    s.now += 5_000
    w.look() // the same one again is not new
    expect(s.sent).toHaveLength(2)
    expect(s.sent[1].priority).toBe(5) // the words did not change
  })

  it('finished: not for a pause between turns, then said, then the card ends', () => {
    const { s, w, aps, last } = setup()
    w.register(phone)
    s.count = { needsYou: 0, working: 0, ready: 4 }
    const stopped = (s.now += MIN)
    expect(w.look()).toBe(true)
    expect(s.sent).toHaveLength(1)
    s.now += WORK.settleMs
    expect(w.look()).toBe(false)
    expect(last()).toMatchObject({ working: 0, ready: 4, finishedAt: stopped })
    expect(last().since).toBeUndefined()
    s.now = stopped + WORK.keepFinishedMs
    w.look()
    expect(aps().event).toBe('end')
    expect(w.active).toBe(false)
    expect(s.kept).toEqual([])
  })

  it('a short pause keeps "since"; a real one starts it anew', () => {
    const { s, w } = setup()
    const t0 = s.now
    w.note(true)
    s.now += MIN
    w.note(false)
    s.now += 5_000
    w.note(true)
    expect(w.facts().since).toBe(t0)
    w.note(false)
    s.now += MIN
    expect(w.facts().since).toBe(s.now)
  })

  it('Mac away: said when it sleeps, silent until it is really back', () => {
    const { s, w, last } = setup()
    w.register(phone)
    s.now += MIN
    w.leaving()
    expect(last()).toMatchObject({ away: true, working: 3, at: s.now })
    s.now += 20 * MIN
    w.look() // a dark wake
    expect(s.sent).toHaveLength(2)
    w.back()
    expect(last().away).toBeUndefined()
    // A nap: "Mac away" does not stay on the card.
    w.leaving()
    s.now += 5_000
    w.back()
    expect(last().away).toBeUndefined()
    expect(s.sent).toHaveLength(5)
    // A sleep nobody announced: nothing is vouched for until it stays awake.
    w.jumped()
    s.now += 30_000
    w.look()
    expect(s.sent).toHaveLength(5)
  })

  it('no relay link: tried again; a removed phone hears nothing', () => {
    const { s, w } = setup()
    s.up = false
    w.register(phone)
    expect(w.look()).toBe(true)
    s.up = true
    w.look()
    expect(s.sent).toHaveLength(1)
    s.paired = false
    s.now += WORK.heartbeatMs
    w.look()
    expect(s.sent).toHaveLength(1)
    expect(w.active).toBe(false)
  })

  it('goes on after a restart, once the agents had time to come back', () => {
    const { s, w } = setup([{ ...phone, at: 1_900_000_000_000 }])
    s.count = { needsYou: 0, working: 0, ready: 0 }
    expect(w.look()).toBe(true)
    s.now += WORK.awakeMs
    s.count = { needsYou: 0, working: 1, ready: 0 }
    w.look()
    expect(s.sent).toHaveLength(1)
  })

  it('what leaves the Mac shows no count, id or word, and another key opens nothing', () => {
    const { s, w } = setup()
    s.count = { needsYou: 1, working: 2, ready: 3, chat: 'chat-secret', request: 'req-secret' }
    w.register(phone)
    const out = JSON.stringify(s.sent[0])
    expect(out).not.toMatch(/secret|needsYou|working|ready/)
    expect(Object.keys(s.sent[0].payload)).toEqual(['aps'])
    const blob = (s.sent[0].payload.aps as { 'content-state': { sealed: string } })['content-state']
      .sealed
    expect(openWork(Buffer.alloc(32, 8), blob)).toBeNull()
    // Same length whatever it says.
    const f = { needsYou: 0, working: 0, ready: 0, at: 1, until: 2 }
    expect(sealWork(key, f).length).toBe(blob.length)
  })

  it('the fixture the phone opens too', () => {
    const v = JSON.parse(
      readFileSync(join(__dirname, '../../shared/fixtures/companion/work-activity.json'), 'utf8')
    )
    expect(sealWork(Buffer.from(v.key, 'base64'), v.facts, Buffer.from(v.nonce, 'base64'))).toBe(
      v.sealed
    )
  })
})

describe('what counts as working', () => {
  beforeEach(() => {
    h.busy = []
    h.gates.clear()
    h.secret.clear()
    h.workers.clear()
  })
  const tools = (sessions: object[], o = {}): never =>
    ({
      conductorOverview: () => [{ workspaceId: 'w', needsYou: 0, working: 0, ready: 0, ...o }],
      conductorStateFor: () => ({ sessions })
    }) as never

  it('agents, the Conductor itself and ordinary chats; agents once; never an incognito chat', () => {
    h.busy = [
      ['agent', 'w'],
      ['main', 'w'],
      ['solo', 'x'],
      ['hidden', 'x']
    ]
    h.workers.add('agent')
    h.secret.add('hidden')
    const c = countWork(
      tools([{ chatId: 'agent', status: 'working', progress: { done: 3, total: 7 } }], {
        working: 1,
        ready: 2
      })
    )
    expect(c).toEqual({ needsYou: 0, working: 3, ready: 2, chat: 'agent' })
  })
  it('steps only for the one agent that works', () => {
    const c = countWork(
      tools([{ chatId: 'agent', status: 'working', progress: { done: 3, total: 7 } }], {
        working: 1
      })
    )
    expect(c).toMatchObject({ done: 3, total: 7 })
  })
  it('a chat held at a permission needs you, it does not work', () => {
    h.busy = [['solo', 'x']]
    h.gates.add('solo')
    expect(countWork(tools([]))).toEqual({ needsYou: 1, working: 0, ready: 0, chat: 'solo' })
  })
  it('a tap opens the agent that needs you, with its request', () => {
    const c = countWork(
      tools(
        [
          { chatId: 'a', status: 'working' },
          { chatId: 'b', status: 'needs-you', approval: { requestId: 'r' } }
        ],
        { working: 1, needsYou: 1 }
      )
    )
    expect(c).toMatchObject({ chat: 'b', request: 'r' })
  })
})

describe('on this Mac', () => {
  const OLD = 'cove.companion.workActivity'
  beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'] }))
  afterAll(() => void vi.useRealTimers())
  const facts = async (): Promise<Record<string, number>> =>
    ((await workActivityRpc('activity.facts', {}, 'p1')) as unknown as { result: never }).result

  it('the card key is under a name only main writes, and the old copy is gone', async () => {
    h.busy = []
    h.secret.clear()
    h.kv.set(OLD, 'old')
    startWorkActivity(() => true)
    expect(h.kv.has(OLD)).toBe(false)
    const { token, env, key: k } = phone
    await workActivityRpc('activity.register', { token, env, key: k }, 'p1')
    expect([...h.kv.keys()]).toEqual(['companion.workActivity'])
    // The window drops its copies of these and cannot write them back (main.tsx, store.ts kv:set).
    expect(isMainOwnedKey('companion.workActivity')).toBe(true)
    expect(isMainOwnedKey(OLD)).toBe(true)
  })

  it('an incognito chat does not move "finished"', async () => {
    const say = (busy: [string, string][]): void => {
      h.busy = busy
      h.busyHeard.forEach((f) => f())
    }
    h.secret.add('hidden')
    say([['solo', 'x']])
    vi.advanceTimersByTime(MIN)
    say([])
    const done = (await facts()).finishedAt
    vi.advanceTimersByTime(MIN)
    say([['hidden', 'x']])
    vi.advanceTimersByTime(MIN)
    say([])
    expect((await facts()).finishedAt).toBe(done)
  })
})
