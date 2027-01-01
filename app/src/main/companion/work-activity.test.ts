import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const h = vi.hoisted(() => ({
  busy: [] as [string, string][],
  gates: new Set<string>(),
  secret: new Set<string>(),
  workers: new Set<string>(),
  kv: new Map<string, string>(),
  busyHeard: [] as (() => void)[],
  power: new Map<string, () => void>(),
  battery: undefined as { percent: number; pluggedIn: boolean } | null | undefined,
  batteryRead: 0
}))
vi.mock('electron', () => ({
  powerMonitor: { on: (k: string, f: () => void) => void h.power.set(k, f) }
}))
vi.mock('./battery', () => ({
  latestBattery: () => h.battery,
  freshBattery: async () => void h.batteryRead++
}))
vi.mock('../hooks', () => ({
  hasPendingGate: (c: string) => h.gates.has(c),
  hookBus: { on: () => undefined }
}))
vi.mock('../conductor-store', () => ({
  conductorOfWorker: (_: unknown, c: string) => (h.workers.has(c) ? 'w' : null),
  conductorOfMain: (_: unknown, c: string) => (c === 'main' ? {} : null)
}))
vi.mock('../store', () => ({
  getDb: () => ({}),
  getChat: (c: string) => ({ title: `Title of ${c}` }),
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
  finishedAt: () => true,
  needsThePerson: () => [],
  promptSince: () => undefined // no chat has an open prompt here
}))
vi.mock('./devices', () => ({ listDevices: () => [{ id: 'p1' }] }))
vi.mock('./identity', () => ({ protect: (b: Buffer) => b, unprotect: (b: Buffer) => b }))
vi.mock('../util', () => ({ conductorChangedStamp: () => 0 }))

import {
  openWork,
  sealWork,
  WORK,
  WorkActivity,
  WorkSpans,
  type WorkCount,
  type WorkItem,
  type WorkPush,
  type WorkRegistration
} from './work-activity'
import { countWork, startWorkActivity, workActivityCards, workActivityRpc } from './work-activity-live'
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

  it.each(['work-activity', 'work-activity-more', 'work-activity-rest', 'work-activity-mac'])(
    'the fixture the phone opens too: %s',
    (name) => {
      const v = JSON.parse(
        readFileSync(join(__dirname, `../../shared/fixtures/companion/${name}.json`), 'utf8')
      )
      expect(sealWork(Buffer.from(v.key, 'base64'), v.facts, Buffer.from(v.nonce, 'base64'))).toBe(
        v.sealed
      )
    }
  )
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
    expect(c).toEqual({ needsYou: 0, working: 3, ready: 2, chat: 'agent', waits: { waits: 0 } })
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
    const items: WorkItem[] = []
    const t = { ...(tools([]) as object), promptSince: () => T } as never
    expect(countWork(t, items)).toMatchObject({ needsYou: 1, working: 0, ready: 0, chat: 'solo' })
    expect(items).toMatchObject([{ state: 'ask', kind: 'permission', at: T }])
  })
  it('who waits for something else, and whether all of it is CI or a review', () => {
    const count = (waiting: number, checks?: boolean): WorkCount['waits'] =>
      countWork({
        ...(tools([], { waiting }) as object),
        ...(checks === undefined ? {} : { waitsForChecks: () => checks })
      } as never).waits
    expect(count(0, true)).toEqual({ waits: 0 })
    expect(count(2, true)).toEqual({ waits: 2, checks: true })
    expect(count(2, false)).toEqual({ waits: 2 })
    expect(count(2)).toEqual({ waits: 2 })
  })
  it('the Conductor itself is marked: its end says nothing of the agents', () => {
    h.busy = [
      ['main', 'w'],
      ['solo', 'x']
    ]
    const items: WorkItem[] = []
    countWork(tools([]), items)
    expect(items.map((i) => i.main)).toEqual([true, undefined])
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
    expect(c).toEqual({ needsYou: 1, working: 0, ready: 0, waits: { waits: 0 }, chat: 'marked' })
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
    expect(c).toEqual({
      needsYou: 1,
      working: 0,
      ready: 0,
      waits: { waits: 0 },
      chat: 'main',
      request: 'r'
    })
  })
})

const T = 1_900_000_000_000
const item = (chat: string, state: 'ask' | 'work', o: Partial<WorkItem> = {}): WorkItem => ({
  chat,
  project: 'p',
  title: `Title ${chat}`,
  state,
  ...o
})

/** Everybody who leaves the list finished, unless said otherwise. */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const spans = (finished: (c: string) => boolean = () => true) => {
  const s = new WorkSpans()
  return {
    more: () => s.more(),
    see: (items: WorkItem[], now: number) => s.see(items, now, finished)
  }
}

describe('the summary under the counts', () => {
  it('who asks first, who is longest at work, who finished last', () => {
    const s = spans()
    s.see([item('a', 'work', { at: T - 9 * MIN }), item('b', 'work', { project: 'q' })], T)
    s.see(
      [
        item('a', 'work', { at: T - 9 * MIN }),
        item('c', 'ask', { kind: 'question', at: T + 1000 }),
        item('d', 'ask', { kind: 'permission', at: T - 1000 })
      ],
      T + MIN
    )
    // b only paused so far: neither at work nor finished.
    expect(s.more()).toEqual({
      projects: 1,
      questions: 1,
      permissions: 1,
      asked: T - 1000,
      longest: T - 9 * MIN,
      rows: [
        { title: 'Title d', state: 'ask', at: T - 1000 },
        { title: 'Title c', state: 'ask', at: T + 1000 },
        { title: 'Title a', state: 'work', at: T - 9 * MIN }
      ]
    })
    s.see([item('a', 'work', { at: T - 9 * MIN })], T + 2 * MIN)
    expect(s.more()).toMatchObject({ last: T + MIN, projects: 1 })
    expect(s.more().rows).toEqual([
      { title: 'Title a', state: 'work', at: T - 9 * MIN },
      { title: 'Title b', state: 'done', at: T + MIN }
    ])
    expect(s.more()).not.toHaveProperty('questions')
  })
  it('a pause between two turns keeps "since"; an answered question is not "finished"', () => {
    const s = spans()
    s.see([], T - 1000)
    s.see([item('a', 'work'), item('b', 'ask')], T)
    s.see([], T + 5000)
    s.see([item('a', 'work')], T + 10_000)
    expect(s.more()).toMatchObject({ longest: T })
    s.see([item('a', 'work')], T + MIN)
    expect(s.more()).not.toHaveProperty('last')
  })
  it('a kind that is not known leaves the breakdown out rather than count wrong', () => {
    const s = spans()
    s.see([item('a', 'ask', { kind: 'question' }), item('b', 'ask')], T)
    expect(s.more()).not.toHaveProperty('questions')
    expect(s.more()).not.toHaveProperty('permissions')
  })
  it('forty agents with endless titles: three rows, short titles, far below 4 KB', () => {
    const { s, w } = setup()
    const d = (w as unknown as { d: { items?: () => WorkItem[] } }).d
    d.items = () =>
      Array.from({ length: 40 }, (_, i) =>
        item(`c${i}`, 'work', { title: 'ปรับ\n  หน้า 🎨'.repeat(60) })
      )
    w.register({ ...phone, titles: true })
    const { more } = openWork(
      key,
      (s.sent[0].payload.aps as { 'content-state': { sealed: string } })['content-state'].sealed
    )!
    expect(more!.rows).toHaveLength(3)
    for (const r of more!.rows!) {
      expect([...r.title].length).toBeLessThanOrEqual(60)
      expect(r.title).not.toContain('\n')
    }
    expect(JSON.stringify(s.sent[0].payload).length).toBeLessThan(3500)
  })
  it('titles only for a phone that asked; turned off, the card is told at once', () => {
    const { s, w, last } = setup()
    const d = (w as unknown as { d: { items?: () => WorkItem[] } }).d
    d.items = () => [item('a', 'work', { title: 'My secret plan' })]
    w.register(phone)
    expect(last().more).toMatchObject({ projects: 1 })
    expect(JSON.stringify(last())).not.toContain('secret')
    w.register({ ...phone, titles: true })
    expect(last().more!.rows![0].title).toBe('My secret plan')
    expect(s.kept[0].titles).toBe(true)
    w.register(phone)
    expect(s.sent).toHaveLength(3)
    expect(JSON.stringify(last())).not.toContain('secret')
    expect(s.kept[0]).not.toHaveProperty('titles')
    w.register(phone)
    expect(s.sent).toHaveLength(3)
  })
  it('only the summary changed: not more often than its own gap, and it costs no budget', () => {
    const { s, w } = setup()
    let steps = 1
    const d = (w as unknown as { d: { items?: () => WorkItem[] } }).d
    d.items = () => [item('a', 'work', { done: steps, total: 7 })]
    w.register({ ...phone, titles: true })
    steps = 2
    s.now += WORK.moreGapMs - 1
    w.look()
    expect(s.sent).toHaveLength(1)
    s.now += 1
    w.look()
    expect(s.sent).toHaveLength(2)
    expect(s.sent[1].priority).toBe(5)
  })
  it('one agent or forty: the same length on the wire without titles', () => {
    const len = (n: number): number => {
      const { s, w } = setup()
      const d = (w as unknown as { d: { items?: () => WorkItem[] } }).d
      d.items = () => Array.from({ length: n }, (_, i) => item(`c${i}`, i % 2 ? 'ask' : 'work'))
      w.register(phone)
      return JSON.stringify(s.sent[0].payload).length
    }
    expect(len(1)).toBe(len(40))
  })
})

describe('the summary says only what is known', () => {
  /** A card whose Mac works on `s.items`. */
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  const card = () => {
    const x = setup()
    const live = { items: [item('a', 'work'), item('b', 'work')] }
    const d = (x.w as unknown as { d: Record<string, unknown> }).d
    d.items = () => live.items
    d.finished = () => true
    const pass = (ms: number): void => {
      // As the slow tick looks.
      for (let t = 0; t < ms; t += MIN) {
        x.s.now += Math.min(MIN, ms - t)
        x.w.look()
      }
    }
    return { ...x, live, pass }
  }
  it('seen while it happened: the time is right', () => {
    const { s, w, live, pass } = card()
    w.register(phone)
    pass(3 * MIN)
    live.items = [item('b', 'work')]
    pass(3 * MIN)
    expect(w.facts().more!.last).toBe(s.now - 2 * MIN)
  })
  it('card, gap, new card: who ended in between is not "last finished", nor what came before', () => {
    const { s, w, live, pass } = card()
    w.register(phone)
    pass(MIN)
    live.items = [item('b', 'work')]
    pass(2 * MIN)
    expect(w.facts().more).toHaveProperty('last')
    w.forget('p1')
    s.now += 4 * 60 * MIN
    live.items = [item('c', 'work')]
    w.register(phone)
    pass(2 * MIN)
    expect(w.facts().more).not.toHaveProperty('last')
    // From here on it is seen again.
    live.items = [item('d', 'work')]
    pass(2 * MIN)
    expect(w.facts().more!.last).toBe(s.now - MIN)
  })
  it.each([
    ['said', true],
    ['not said', false]
  ])('the Mac slept four hours (%s): the same', (_, told) => {
    const { s, w, live, pass } = card()
    w.register(phone)
    pass(MIN)
    if (told) w.leaving()
    s.now += 4 * 60 * MIN
    live.items = [item('b', 'work')]
    if (told) w.back()
    else w.jumped()
    pass(3 * MIN)
    const { more } = w.facts()
    expect(more).not.toHaveProperty('last')
    // Nobody knows since when b works: its row says no time either.
    expect(more).not.toHaveProperty('longest')
    expect(more!.rows).toEqual([{ title: 'Title b', state: 'work' }])
  })
  it('an ask nobody looked at has no time; one that came while looking has', () => {
    const { s, w, live, pass } = card()
    live.items = [item('x', 'ask', { kind: 'permission' })]
    s.count = { needsYou: 1, working: 0, ready: 0 }
    w.register(phone)
    w.forget('p1')
    s.now += 4 * 60 * MIN
    expect(w.facts().more).toMatchObject({ permissions: 1, questions: 0 })
    expect(w.facts().more).not.toHaveProperty('asked')
    live.items = []
    w.register(phone)
    pass(2 * MIN)
    live.items = [item('x', 'ask', { kind: 'permission' })]
    pass(MIN)
    expect(w.facts().more!.asked).toBe(s.now)
  })
  it('gone to wait for CI, stopped or closed is not finished', () => {
    const s = spans((c) => c !== 'ci')
    const all = [item('ci', 'work'), item('ok', 'work'), item('b', 'work')]
    s.see(all, T)
    s.see(all.slice(1), T + MIN)
    s.see(all.slice(1), T + 2 * MIN)
    expect(s.more()).not.toHaveProperty('last')
    expect(JSON.stringify(s.more().rows)).not.toContain('Title ci')
    s.see(all.slice(2), T + 3 * MIN)
    s.see(all.slice(2), T + 4 * MIN)
    expect(s.more().rows).toContainEqual({ title: 'Title ok', state: 'done', at: T + 3 * MIN })
  })
  it('one works, three wait in three other projects: at work in one', () => {
    const s = spans()
    const wait = ['q', 'r', 's'].map((p) => item(p, 'ask', { project: p, kind: 'question' }))
    s.see([item('a', 'work'), ...wait], T)
    expect(s.more()).toMatchObject({ projects: 1, questions: 3 })
    // A chat outside any project works in none.
    s.see([item('a', 'work'), item('z', 'work', { project: '' }), ...wait], T + 1000)
    expect(s.more().projects).toBe(1)
    s.see(wait, T + 2000)
    expect(s.more().projects).toBe(0)
  })
  it('finished and at work again: listed once', () => {
    const s = spans()
    const [a, b] = [item('a', 'work'), item('b', 'work')]
    s.see([a, b], T)
    s.see([b], T + 1000)
    s.see([b], T + 30_000)
    expect(s.more().rows!.map((r) => r.state)).toEqual(['work', 'done'])
    s.see([a, b], T + MIN)
    expect(
      s
        .more()
        .rows!.map((r) => r.title)
        .sort()
    ).toEqual(['Title a', 'Title b'])
    expect(s.more().last).toBe(T + 1000)
  })
  it.each(['no relay link', 'just awake', 'inside the gap after a change'])(
    'titles switched off (%s), then the Mac goes: none leaves it any more',
    (when) => {
      const { s, w, live, last } = card()
      w.register({ ...phone, titles: true })
      expect(JSON.stringify(last())).toContain('Title')
      s.now += when === 'inside the gap after a change' ? 5000 : MIN
      if (when === 'no relay link') s.up = false
      if (when === 'just awake') w.jumped()
      if (when.startsWith('inside')) {
        live.items = []
        s.count = { needsYou: 0, working: 0, ready: 1 }
      }
      w.register(phone)
      s.up = true
      s.now += 1000
      w.leaving()
      expect(last().away).toBe(true)
      expect(JSON.stringify(last())).not.toContain('Title')
    }
  )
})

describe('nothing runs: finished or not', () => {
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  const card = () => {
    const x = setup()
    const live = { items: [item('a', 'work')], waits: 0, bad: new Set<string>() }
    const d = (x.w as unknown as { d: Record<string, unknown> }).d
    const count = (): void =>
      void (x.s.count = {
        needsYou: live.items.filter((i) => i.state === 'ask').length,
        working: live.items.filter((i) => i.state === 'work').length,
        ready: 0,
        waits: { waits: live.waits, ...(live.waits ? { checks: true as const } : {}) }
      })
    d.items = () => live.items
    d.finished = (c: string) => !live.bad.has(c)
    const pass = (ms: number): void => {
      for (let t = 0; t < ms; t += 5000) {
        x.s.now += 5000
        count()
        x.w.look()
      }
    }
    count()
    x.w.register(phone)
    pass(MIN)
    return { ...x, live, pass }
  }
  it('it finished and nobody waits: since when', () => {
    const { s, live, pass, last } = card()
    expect(last()).not.toHaveProperty('rest')
    live.items = []
    pass(MIN)
    expect(last().rest).toEqual({ waits: 0, finished: s.now - MIN + 5000 })
    // The words an older phone reads are as they were.
    expect(last()).toMatchObject({ needsYou: 0, working: 0, finishedAt: s.now - MIN + 5000 })
  })
  it('it waits for CI: not finished; through and ready: finished from then on', () => {
    const { s, live, pass, last } = card()
    const stopped = s.now + 5000
    live.items = []
    live.waits = 1
    live.bad.add('a')
    pass(2 * MIN)
    expect(last().rest).toEqual({ waits: 1, checks: true })
    expect(last().finishedAt).toBe(stopped)
    live.waits = 0
    live.bad.clear()
    pass(MIN)
    expect(last().rest).toEqual({ waits: 0, finished: s.now - MIN + 5000 })
    expect(last().finishedAt).toBe(stopped)
  })
  it('another one finished while one waits: not finished either', () => {
    const { live, pass, last } = card()
    live.items = []
    live.waits = 1
    pass(MIN)
    expect(last().rest).toEqual({ waits: 1, checks: true })
  })
  it('stopped or failed: nothing is said to be finished; closed after it finished: it stays', () => {
    const { live, pass, last } = card()
    live.bad.add('a')
    live.items = []
    pass(MIN)
    expect(last().rest).toEqual({ waits: 0 })
    live.bad.clear()
    live.items = [item('b', 'work')]
    pass(MIN)
    live.items = []
    pass(MIN)
    const { finished } = last().rest!
    expect(finished).toBeDefined()
    live.bad.add('b')
    pass(5 * MIN)
    expect(last().rest).toEqual({ waits: 0, finished })
  })
  it('the last one counts; two in one look only when both finished', () => {
    for (const [first, then, ok] of [
      [['b'], ['a'], true],
      [['a'], ['b'], false],
      [['a', 'b'], [], false],
      [['a', 'c'], [], true]
    ] as [string[], string[], boolean][]) {
      const { live, pass, last } = card()
      live.bad.add('b')
      const by = (l: string[]): WorkItem[] => l.map((c) => item(c, 'work'))
      live.items = by([...first, ...then])
      pass(MIN)
      live.items = by(then)
      pass(MIN)
      live.items = []
      pass(MIN)
      expect(['finished' in last().rest!, first, then]).toEqual([ok, first, then])
    }
  })
  it("the Conductor answers a stopped agent's end: still not finished; alone, its own end counts", () => {
    const { live, pass, last } = card()
    const main = { ...item('m', 'work'), main: true as const }
    live.bad.add('a')
    live.items = [main]
    pass(MIN)
    live.items = []
    pass(MIN)
    expect(last().rest).toEqual({ waits: 0 })
    live.items = [main]
    pass(MIN)
    live.items = []
    pass(MIN)
    expect(last().rest).toHaveProperty('finished')
  })
  it('nobody saw it end (the Mac slept, a restart): not said to be finished', () => {
    const { s, w, live, pass, last } = card()
    w.leaving()
    s.now += 4 * 60 * MIN
    live.items = []
    w.back()
    pass(MIN)
    expect(last().away).toBeUndefined()
    expect(last().rest).toEqual({ waits: 0 })
    const again = card()
    again.live.items = []
    const d = (again.w as unknown as { d: ConstructorParameters<typeof WorkActivity>[0] }).d
    const fresh = new WorkActivity({
      ...d,
      count: () => ({ needsYou: 0, working: 0, ready: 1, waits: { waits: 0 } })
    })
    expect(fresh.facts().rest).toEqual({ waits: 0 })
  })
})

describe('the computer itself', () => {
  type Battery = { percent: number; pluggedIn: boolean } | null | undefined
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  function mac(battery: Battery) {
    const all = setup()
    const m = { ...all, battery }
    ;(all.w as unknown as { d: { battery: () => Battery } }).d.battery = () => m.battery
    all.w.register(phone)
    return m
  }

  it('online with its battery; a Mac without one, or not read lately, says no percent', () => {
    expect(mac({ percent: 64, pluggedIn: false }).last().mac).toEqual({
      battery: { percent: 64, pluggedIn: false }
    })
    expect(mac(null).last().mac).toEqual({})
    expect(mac(undefined).last().mac).toEqual({})
  })
  it('two hours on battery, a percent a minute: not one push more than without a battery', () => {
    const run = (battery: Battery): number => {
      const m = mac(battery)
      for (let i = 0; i < 120 * 12; i++) {
        m.s.now += 5_000
        if (m.battery && i % 12 === 0 && m.battery.percent > 21)
          m.battery = { percent: m.battery.percent - 1, pluggedIn: false }
        m.w.look()
      }
      if (m.battery) expect(m.last().mac!.battery!.percent).toBeLessThan(30)
      return m.s.sent.length
    }
    expect(run({ percent: 100, pluggedIn: false })).toBe(run(null))
  })
  it('charger out, low, charger in: one push each, without budget', () => {
    const m = mac({ percent: 22, pluggedIn: true })
    const step = (battery: Battery, more: number): void => {
      const before = m.s.sent.length
      m.battery = battery
      m.s.now += MIN
      m.w.look()
      expect(m.s.sent.length - before).toBe(more)
      if (more) expect(m.s.sent.at(-1)!.priority).toBe(5)
      if (more) expect(m.last().mac).toEqual({ battery })
    }
    step({ percent: 22, pluggedIn: false }, 1)
    step({ percent: 21, pluggedIn: false }, 0)
    step({ percent: 20, pluggedIn: false }, 1)
    step({ percent: 19, pluggedIn: false }, 0)
    step({ percent: 19, pluggedIn: true }, 1)
  })
  it('a loose charger is told once a minute at most', () => {
    const m = mac({ percent: 15, pluggedIn: true })
    for (let i = 1; i <= 120; i++) {
      m.battery = { percent: 15, pluggedIn: i % 2 === 0 }
      m.s.now += 5_000
      m.w.look()
    }
    expect(m.s.sent.length).toBeLessThanOrEqual(11)
  })
  it('a long quiet turn: a sign of life often enough to lose one, and the word ends by itself', () => {
    const m = mac({ percent: 64, pluggedIn: false })
    const t0 = m.s.now
    // Looked at once a minute when nothing changes.
    for (let i = 0; i < 60; i++) {
      m.s.now += MIN
      m.w.look()
    }
    const at = m.s.sent.map((_, i) => m.aps(i).timestamp as unknown as number)
    expect(m.s.sent.length - 1).toBe(15)
    for (let i = 2; i < at.length; i++)
      expect((at[i] - at[i - 2]) * 1000).toBeLessThan(WORK.freshMs)
    expect(m.s.now - t0).toBe(60 * MIN)
    expect(m.last()).toMatchObject({ working: 3, until: m.s.now + 10 * MIN })
  })
  it('going to sleep: the battery as of that moment, and no online', () => {
    const m = mac({ percent: 9, pluggedIn: false })
    m.battery = { percent: 7, pluggedIn: false }
    m.w.leaving()
    expect(m.last()).toMatchObject({ away: true, mac: { battery: { percent: 7 } } })
  })
  it('the last word on a card claims nothing of a Mac that will not speak again', () => {
    const m = mac({ percent: 64, pluggedIn: false })
    m.s.now += WORK.endMs
    m.w.look()
    expect(m.aps().event).toBe('end')
    expect(m.last()).not.toHaveProperty('mac')
  })
  it('the same length on the wire at 5 and at 100 percent', () => {
    const len = (percent: number): number =>
      JSON.stringify(mac({ percent, pluggedIn: true }).s.sent[0].payload).length
    expect(len(5)).toBe(len(100))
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
    h.gates.clear()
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

  it('the phone is told the summary, with titles only when it asks for them', async () => {
    const say = (busy: [string, string][]): void => {
      h.busy = busy
      h.busyHeard.forEach((f) => f())
    }
    h.secret.add('hidden')
    const began = Date.now()
    say([
      ['main', 'w'],
      ['solo', 'x'],
      ['hidden', 'y']
    ])
    vi.advanceTimersByTime(MIN)
    expect((await facts()).more).toEqual({ projects: 2, longest: began })
    const all = (await workActivityRpc('activity.facts', { titles: true }, 'p1')) as unknown as {
      result: { more: { rows: { title: string }[] } }
    }
    expect(all.result.more.rows.map((r) => r.title)).toEqual(['Conductor', 'Title of solo'])
    say([])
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

  it('the battery is read before the phone is answered, and as soon as the charger moves', async () => {
    h.battery = { percent: 41, pluggedIn: false }
    const before = h.batteryRead
    expect(await facts()).toMatchObject({ mac: { battery: { percent: 41, pluggedIn: false } } })
    expect(h.batteryRead).toBe(before + 1)
    expect(workActivityCards()).toBe(1) // a card is up: looked at every minute with no phone connected
    h.power.get('on-ac')!()
    h.power.get('on-battery')!()
    h.power.get('resume')!()
    expect(h.batteryRead).toBe(before + 4)
    h.battery = undefined
  })
})
