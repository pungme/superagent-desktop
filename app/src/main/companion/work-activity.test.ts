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
  agentsAtWork: () => [],
  needsThePerson: () => []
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

  it('answered after a long wait: a look between the answer and the next turn ends nothing', () => {
    const { s, w, aps, last } = setup()
    w.register(phone)
    s.now += MIN
    s.count = { needsYou: 1, working: 0, ready: 0, chat: 'c1', request: 'r1' }
    for (let i = 0; i < 30; i++) {
      w.look()
      s.now += MIN
    }
    s.count = { needsYou: 0, working: 0, ready: 0 }
    const answered = s.now
    expect(w.look()).toBe(true)
    expect(last().needsYou).toBe(1)
    s.now += 5_000
    s.count = { needsYou: 0, working: 1, ready: 0, chat: 'c1' }
    w.look()
    s.now += WORK.moveGapMs
    w.look()
    expect(w.active).toBe(true)
    expect(last()).toMatchObject({ needsYou: 0, working: 1 })
    expect(s.sent.every((p) => (p.payload.aps as { event: string }).event === 'update')).toBe(true)
    // The wait really was the end: "Finished" is when it was answered, and the card stays its ten minutes.
    const t = (s.now += MIN)
    s.count = { needsYou: 1, working: 0, ready: 0, chat: 'c1', request: 'r2' }
    w.look()
    s.now = t + 30 * MIN
    s.count = { needsYou: 0, working: 0, ready: 0 }
    w.look()
    s.now += WORK.settleMs
    w.look()
    expect(aps().event).toBe('update')
    expect(last().finishedAt).toBe(t + 30 * MIN)
    expect(answered).toBeLessThan(t)
    s.now = t + 30 * MIN + WORK.keepFinishedMs
    w.look()
    expect(aps().event).toBe('end')
  })

  it.each([
    ['work', { needsYou: 0, working: 2, ready: 0, chat: 'c1' }],
    ['a question', { needsYou: 1, working: 0, ready: 0, chat: 'c1', request: 'r1' }]
  ])(
    '%s for more than eight hours: the last word is "Last seen", said before iOS ends the card',
    (_, count) => {
      const { s, w, aps, last } = setup()
      s.count = count
      const started = s.now
      s.now += 20 * MIN // the Mac heard of the card later than it began
      w.register({ ...phone, startedAt: started })
      while (w.active && s.now < started + 9 * 60 * MIN) {
        s.now += MIN
        w.look()
      }
      expect(aps().event).toBe('end')
      expect(s.now).toBeLessThan(started + 8 * 60 * MIN)
      expect(s.now).toBeGreaterThan(started + 7.75 * 60 * MIN)
      // Over on any clock, also a phone's that is a little behind.
      expect(last()).toMatchObject({ working: count.working, at: s.now, until: 0 })
      expect(aps()['stale-date']).toBe(Math.floor(s.now / 1000))
      expect(s.kept).toEqual([])
    }
  )

  it('no link at that moment: the end is tried again', () => {
    const { s, w, aps } = setup()
    w.register({ ...phone, startedAt: s.now })
    s.now += WORK.endMs
    s.up = false
    expect(w.look()).toBe(true)
    expect(w.active).toBe(true)
    s.up = true
    s.now += MIN
    w.look()
    expect(aps().event).toBe('end')
  })

  it('all done just before the eight hours: it says finished, not "Last seen"', () => {
    const { s, w, aps, last } = setup()
    w.register({ ...phone, startedAt: s.now })
    const done = (s.now += WORK.endMs - MIN)
    s.count = { needsYou: 0, working: 0, ready: 1 }
    w.look()
    s.now += MIN
    w.look()
    expect(aps().event).toBe('end')
    expect(last()).toMatchObject({ finishedAt: done, until: s.now + WORK.freshMs })
  })

  it('a start in the future counts from now; one kept from before has none', () => {
    const { s, w } = setup()
    w.register({ ...phone, startedAt: s.now + 60 * MIN })
    expect(s.kept[0].startedAt).toBe(s.now)
    const old = setup([{ ...phone, at: s.now }])
    old.s.now += WORK.endMs
    old.w.look()
    expect(old.aps().event).toBe('end')
  })

  it('a new relay link: what went out just before it may be lost, so it is said again, once', () => {
    const { s, w, last } = setup()
    w.register(phone)
    s.now += MIN
    w.leaving()
    s.now += 60 * MIN
    w.back() // into a socket that died in the sleep
    expect(s.sent).toHaveLength(3)
    s.now += 4_000
    w.linked()
    w.look()
    expect(s.sent).toHaveLength(4)
    expect(s.sent[3].priority).toBe(10)
    expect(last().away).toBeUndefined()
    s.now += 5_000
    w.linked() // a link that comes and goes does not use up pushes
    w.look()
    expect(s.sent).toHaveLength(4)
    // Long before the link broke: that one arrived.
    s.now += 3 * MIN
    w.linked()
    w.look()
    expect(s.sent).toHaveLength(4)
  })

  it('awake, but nothing can leave yet: it asks to look again', () => {
    const { s, w } = setup()
    w.register(phone)
    w.leaving()
    s.up = false
    expect(w.back()).toBe(true)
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
  const tools = (agents: object[], o = {}, needs: object[] = []): never =>
    ({
      conductorOverview: () => [{ workspaceId: 'w', needsYou: 0, working: 0, ready: 0, ...o }],
      agentsAtWork: () => agents,
      needsThePerson: () => needs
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
      tools([{ chatId: 'agent', state: 'working', done: 3, total: 7 }], {
        working: 1,
        ready: 2
      })
    )
    expect(c).toEqual({ needsYou: 0, working: 3, ready: 2, chat: 'agent' })
  })
  it('steps only for the one agent that works', () => {
    const c = countWork(
      tools([{ chatId: 'agent', state: 'working', done: 3, total: 7 }], {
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
          { chatId: 'a', state: 'working' },
          { chatId: 'b', state: 'needs-you', request: 'r' }
        ],
        { working: 1, needsYou: 1 },
        [{ chatId: 'b', request: 'r' }]
      )
    )
    expect(c).toMatchObject({ needsYou: 1, chat: 'b', request: 'r' })
  })
  it('a question in the phone’s list is never "finished", whatever the agent’s card says', () => {
    // Marked Waiting: no card counts as "needs you", nothing works.
    const c = countWork(tools([], {}, [{ chatId: 'marked' }]))
    expect(c).toEqual({ needsYou: 1, working: 0, ready: 0, chat: 'marked' })
    const { s, w, last } = setup()
    s.count = c
    w.register(phone)
    s.now += WORK.settleMs * 2
    w.look()
    expect(last().needsYou).toBe(1)
    expect(last().finishedAt).toBeUndefined()
  })
  it('the Conductor’s own request is counted once, though its turn runs', () => {
    h.busy = [['main', 'w']]
    h.gates.add('main')
    const c = countWork(tools([], {}, [{ chatId: 'main', request: 'r' }]))
    expect(c).toEqual({ needsYou: 1, working: 0, ready: 0, chat: 'main', request: 'r' })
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
    const startedAt = Date.now() - MIN
    await workActivityRpc('activity.register', { token, env, key: k, startedAt }, 'p1')
    expect([...h.kv.keys()]).toEqual(['companion.workActivity'])
    const kept = Buffer.from(h.kv.get('companion.workActivity')!, 'base64').toString('utf8')
    expect(JSON.parse(kept)[0].startedAt).toBe(startedAt)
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
