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
  batteryRead: 0,
  cpu: undefined as number | undefined
}))
vi.mock('electron', () => ({
  powerMonitor: { on: (k: string, f: () => void) => void h.power.set(k, f) }
}))
vi.mock('./battery', () => ({
  latestBattery: () => h.battery,
  freshBattery: async () => void h.batteryRead++
}))
vi.mock('./cpu', () => ({
  macCpu: {
    look: () => undefined,
    percent: () => h.cpu,
    fresh: async () => undefined
  }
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
  promptsOf: () => [{ request: 'r1', at: 5 }, { request: 'r2', at: 6 }],
  promptSince: () => undefined // no chat has an open prompt here
}))
vi.mock('./devices', () => ({ listDevices: () => [{ id: 'p1' }] }))
vi.mock('./identity', () => ({ protect: (b: Buffer) => b, unprotect: (b: Buffer) => b }))
vi.mock('../util', () => ({ conductorChangedStamp: () => 0 }))

import {
  byProject,
  openWork,
  sealWork,
  startPush,
  WORK,
  WorkActivity,
  WorkSpans,
  workPush,
  type WorkCount,
  type WorkItem,
  type WorkNeed,
  type WorkPush,
  type WorkRegistration,
  type WorkStandby
} from './work-activity'
import { countWork, startWorkActivity, workActivityCards, workActivityRevoked, workActivityRpc } from './work-activity-live'
import { approvals } from '../pending-approvals'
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

  it.each(['work-activity', 'work-activity-more', 'work-activity-rest', 'work-activity-mac', 'work-activity-cpu', 'work-activity-words', 'work-activity-projects', 'work-activity-conductors'])(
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

  it('agents and ordinary chats; agents once; never an incognito chat, nor the Conductor beside its agents', () => {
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
    expect(c).toEqual({ needsYou: 0, working: 2, ready: 2, chat: 'agent', waits: { waits: 0 } })
  })
  it('the Conductor alone at work is the one that works', () => {
    h.busy = [['main', 'w']]
    expect(countWork(tools([]))).toMatchObject({ needsYou: 0, working: 1, chat: 'main' })
  })
  it('ten that need the person are ten in the parts too, and ten behind a tap', () => {
    // As on the person's Lock Screen: five agents "need you", and five more stand in the list under another state.
    const q = (chatId: string, at: number): object => ({ chatId, title: chatId, id: `q:${chatId}`, kind: 'question', at })
    const needs = [
      { chatId: 'a1', title: 'a1', id: 'a:r1', kind: 'permission', request: 'r1', at: T - 2000 },
      { chatId: 'a1', title: 'a1', id: 'a:r2', kind: 'permission', request: 'r2', at: T - 1000 },
      ...['a2', 'a3', 'a4', 'a5', 'waiting', 'stopped', 'done'].map((c, i) => q(c, T - 9000 + i)),
      { ...q('main', T - 20_000), main: true }
    ]
    h.busy = [['agent', 'w']]
    h.workers.add('agent')
    const at = ['a1', 'a2', 'a3', 'a4', 'a5'].map((chatId) => ({ chatId, state: 'needs-you' }))
    const items: WorkItem[] = []
    const open: WorkNeed[] = []
    const c = countWork(tools([...at, { chatId: 'agent', state: 'working' }], { working: 1 }, needs), items, open)
    expect(c).toMatchObject({ needsYou: 10, working: 1 })
    expect(open).toHaveLength(10)
    const s = new WorkSpans()
    s.see(items, T, () => true)
    expect(s.more(open)).toMatchObject({ questions: 8, permissions: 2, asked: T - 20_000, projects: 1 })
    expect(s.more(open).rows![0]).toEqual({ title: 'main', state: 'ask', at: T - 20_000 })
  })
  it('by project both numbers add up, whoever they come from', () => {
    h.busy = [['agent', 'w'], ['solo', 'x'], ['loose', ''], ['main', 'w']]
    h.workers.add('agent')
    const by = new Map<string, { n: number; q: number }>()
    const needs = [{ chatId: 'a1', id: 'q1', kind: 'question' }, { chatId: 'a2', id: 'q2', kind: 'question' }]
    const c = countWork(tools([], { working: 3 }, needs), [], [], by)
    const { list, more } = byProject(by)
    expect(list).toEqual([{ id: 'w', n: 3, q: 2 }, { id: '', n: 1, q: 0 }, { id: 'x', n: 1, q: 0 }])
    expect(more).toBe(0)
    expect([c.working, c.needsYou]).toEqual([5, 2])
    // Alone at work, the Conductor is the one, here too.
    h.busy = [['main', 'w']]
    by.clear()
    countWork(tools([]), [], [], by)
    expect(byProject(by).list).toEqual([{ id: 'w', n: 1, q: 0 }])
  })
  it('the projects that wait come first, four of them, and how many more', () => {
    const by = new Map([['a', { n: 9, q: 0 }], ['b', { n: 1, q: 1 }], ['c', { n: 2, q: 0 }], ['d', { n: 2, q: 0 }], ['e', { n: 1, q: 0 }], ['f', { n: 0, q: 0 }], ['g', { n: 0, q: 2 }]])
    expect(byProject(by).list.map((p) => p.id)).toEqual(['b', 'g', 'a', 'c'])
    expect(byProject(by).more).toBe(2)
  })
  it('work that moves from one project to another is no push of its own, and the size never tells', () => {
    let by = { list: [{ id: 'w1', n: 3, q: 0 }], more: 0 }
    let now = T
    const sent: WorkPush[] = []
    const w = new WorkActivity({
      count: () => ({ needsYou: 0, working: 3, ready: 0 }),
      items: () => [],
      by: () => by,
      push: (x) => !!sent.push(x),
      paired: () => true,
      save: () => undefined,
      now: () => now
    })
    w.register(phone)
    const first = sent.length
    const id = '0'.repeat(36)
    by = { list: Array.from({ length: 4 }, (_, i) => ({ id: id + i, n: 99, q: 99 })), more: 40 }
    now += 2 * MIN
    w.look()
    expect(sent.length).toBe(first)
    now += 3 * MIN
    w.look()
    expect(sent.length).toBe(first + 1)
    const sealed = sent.map((p) => (p.payload.aps as unknown as { 'content-state': { sealed: string } })['content-state'].sealed)
    expect(openWork(key, sealed.at(-1)!)!.by).toEqual(by)
    expect(new Set(sealed.map((x) => x.length)).size).toBe(1)
    expect(JSON.stringify(sent)).not.toContain('"by"')
  })
  it('with titles on the size never tells either, and the largest push stays under 4 KB', () => {
    const uuid = (i: number): string => '12345678-1234-1234-1234-1234567890' + String(i).padStart(2, '0')
    const made = (projects: number, title: string, titles = true): { raw: number; push: number; start: number } => {
      const sent: WorkPush[] = []
      const n = Math.max(projects, 3)
      const w = new WorkActivity({
        count: () => ({ needsYou: 9999, working: 9999, ready: 9999, done: 999, total: 999, chat: uuid(1), request: 'gate-' + uuid(2) }),
        items: () => Array.from({ length: n }, (_, i) => ({ chat: uuid(i), project: uuid(i % projects), title, state: i % 2 ? 'ask' : 'work', done: 999, total: 999 }) as WorkItem),
        needs: () => Array.from({ length: 9 }, (_, i) => ({ chat: uuid(i), project: uuid(i % projects), title, kind: i % 2 ? 'question' : 'permission', at: T }) as WorkNeed),
        by: () => byProject(new Map(Array.from({ length: projects }, (_, i) => [uuid(i), { n: 9999, q: 9999, d: 9998, t: 9999 }])), () => 99.9),
        cpuOf: () => 99.9,
        battery: () => ({ percent: 100, pluggedIn: false }),
        cpu: () => 100,
        push: (x) => !!sent.push(x),
        paired: () => true,
        save: () => undefined,
        now: () => T
      })
      w.register({ ...phone, titles })
      const facts = openWork(key, (sent[0].payload.aps as unknown as { 'content-state': { sealed: string } })['content-state'].sealed)!
      expect(facts.by!.list).toHaveLength(Math.min(projects, 4))
      if (titles) expect(facts.more!.rows).toHaveLength(3)
      const start = startPush({ device: 'p1', token: phone.token, env: phone.env, key: phone.key, id: uuid(3) }, facts)
      const bytes = (x: unknown): number => Buffer.byteLength(JSON.stringify(x))
      return { raw: bytes(facts), push: bytes(sent[0].payload), start: bytes(start.payload) }
    }
    // Plain, four bytes a letter, escaped, and what JSON writes with six bytes.
    const all = ['x', 'a'.repeat(35), 'a'.repeat(60), '🎨'.repeat(60), '"'.repeat(60), 'a\u0001'.repeat(60), '\ud800'.repeat(60) + 'a'].flatMap((t) => [1, 2, 3, 4, 40].map((k) => made(k, t)))
    expect(Math.max(...all.map((x) => x.raw))).toBeLessThanOrEqual(2048)
    expect(new Set(all.map((x) => x.push)).size).toBe(1)
    // A start never carries titles, whatever the card later may.
    expect(new Set(all.map((x) => x.start)).size).toBe(1)
    const off = [1, 4, 40].map((k) => made(k, 'x', false).push)
    expect(new Set(off).size).toBe(1)
    console.info('largest', { raw: Math.max(...all.map((x) => x.raw)), push: all[0].push, start: all[0].start, off: off[0] })
    expect(all[0].push).toBeLessThan(4096)
    expect(all[0].start).toBeLessThan(4096)
  })
  describe('each Conductor: its steps and its share of the Mac', () => {
    const agents = [
      { chatId: 'a', title: 'A', state: 'working', done: 3, total: 7 },
      { chatId: 'b', title: 'B', state: 'working' }, // keeps no list
      { chatId: 'c', title: 'C', state: 'needs-you', done: 5, total: 5 },
      { chatId: 'd', title: 'D', state: 'working', done: 9, total: 4 } // cannot be true
    ]
    it('the steps of those that keep a list, and none made up', () => {
      const by = new Map()
      const items: WorkItem[] = []
      countWork(tools(agents, { working: 3 }, [{ chatId: 'c', title: 'C', kind: 'question', at: T }]), items, [], by)
      expect(byProject(by, () => 12.5).list).toEqual([{ id: 'w', n: 3, q: 1, d: 8, t: 12, c: 12.5 }])
      // Who waits keeps its list too.
      expect(items.find((i) => i.chat === 'c')).toMatchObject({ state: 'ask', done: 5, total: 5 })
      const none = new Map()
      countWork(tools([agents[1]], { working: 1 }), [], [], none)
      expect(byProject(none).list).toEqual([{ id: 'w', n: 1, q: 0 }])
    })
    const card = (titles: boolean) => {
      const s = { now: T, c: 10, d: 1, flip: false, sent: [] as WorkPush[] }
      const w = new WorkActivity({
        count: () => ({ needsYou: 0, working: 2, ready: 0, chat: 'a' }),
        items: () => ['a', 'b'].map((chat) => ({ chat, project: 'p', title: chat, state: 'work', at: T }) as WorkItem),
        by: () => {
          const all: [string, { n: number; q: number; d?: number; t?: number }][] = [['p', { n: 2, q: 0, d: s.d, t: 4 }], ['o', { n: 1, q: 0 }]]
          const by = byProject(new Map(all), () => s.c)
          return s.flip ? { ...by, list: by.list.reverse() } : by
        },
        battery: () => null,
        cpu: () => 40,
        cpuOf: () => s.c,
        push: (x) => !!s.sent.push(x),
        paired: () => true,
        save: () => undefined,
        now: () => s.now
      })
      w.register({ ...phone, titles })
      const said = (i: number) => openWork(key, (s.sent.at(i)!.payload.aps as unknown as { 'content-state': { sealed: string } })['content-state'].sealed)!
      return { s, w, said }
    }
    it.each([false, true])('two hours of CPU that never rests: not one push more (titles %s)', (titles) => {
      const pushes = (moves: boolean): number => {
        const { s, w } = card(titles)
        for (let t = 0; t < 1440; t++) {
          s.now += 5000
          if (moves) s.c = (s.c * 7 + 3) % 100
          w.look()
        }
        return s.sent.length
      }
      expect(pushes(true)).toBe(pushes(false))
    })
    it.each([false, true])('a step done is told within a minute, quietly, and never more often (titles %s)', (titles) => {
      const { s, w, said } = card(titles)
      s.d = 2
      for (let t = 5000; t < WORK.moreGapMs; t += 5000) (s.now += 5000), w.look()
      expect(s.sent).toHaveLength(1)
      s.now += 5000
      w.look()
      expect(s.sent).toHaveLength(2)
      expect(s.sent[1].priority).toBe(5)
      expect(said(-1).by!.list[0]).toMatchObject({ d: 2, t: 4 })
      // Another step at every look, for an hour: one a minute.
      for (let i = 0; i < 720; i++) (s.now += 5000), (s.d = i % 4), w.look()
      expect(s.sent.length).toBeLessThanOrEqual(62)
      expect(s.sent.slice(1).every((p) => p.priority === 5)).toBe(true)
    })
    it('the same steps in another order are no news', () => {
      const { s, w } = card(false)
      for (let i = 0; i < 47; i++) (s.now += 5000), (s.flip = !s.flip), (s.c = i), w.look()
      expect(s.sent).toHaveLength(1)
    })
    it('sealed, and gone where nobody would correct it: a start, the last word, before a sleep', () => {
      const { s, w, said } = card(true)
      expect(said(0)).toMatchObject({ by: { tap: true, list: [{ c: 10, d: 1, t: 4 }, { c: 10 }] }, more: { rows: [{ c: 10 }, { c: 10 }] } })
      expect(JSON.stringify(s.sent)).not.toMatch(/"(by|c|d|t|tap)"/)
      const start = startPush({ device: 'p1', token: phone.token, env: phone.env, key: phone.key, id: 'k' }, said(0))
      const first = openWork(key, (start.payload.aps as unknown as { 'content-state': { sealed: string } })['content-state'].sealed)!
      const end = workPush(phone as never, said(0), 'end', 10)
      const last = openWork(key, (end.payload.aps as unknown as { 'content-state': { sealed: string } })['content-state'].sealed)!
      w.leaving()
      for (const f of [first, last, said(-1)]) {
        expect(f.by!.list).toEqual([{ id: 'p', n: 2, q: 0, d: 1, t: 4 }, { id: 'o', n: 1, q: 0 }])
        expect(JSON.stringify(f)).not.toContain('"c":')
      }
    })
  })
  it('two permissions of one chat are two', () => {
    h.busy = [['solo', 'x']]
    h.gates.add('solo')
    const open: WorkNeed[] = []
    const t = { ...(tools([]) as object), promptsOf: () => [{ request: 'r1', at: T }, { request: 'r2', at: T + 1 }] } as never
    expect(countWork(t, [], open)).toMatchObject({ needsYou: 2, chat: 'solo', request: 'r1' })
    expect(open[1]).toMatchObject({ request: 'r2', plain: true, title: 'Title of solo' })
  })
  it('a sign-in is none of the two kinds: no parts that do not add up', () => {
    const s = new WorkSpans()
    s.see([], T, () => true)
    const more = s.more([{ kind: 'question', at: T }, { kind: 'signIn', at: T - 1 }])
    expect(more).toMatchObject({ signIns: 1, asked: T - 1 })
    expect(more).not.toHaveProperty('questions')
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
  it('how many finished: each once, the last hour while work goes on, all of it when it is over', () => {
    const s = spans()
    const main = item('main', 'work', { main: true })
    const all = ['a', 'b', 'c', 'd'].map((c) => item(c, 'work'))
    s.see([...all, main], T)
    expect(s.more()).not.toHaveProperty('finished')
    let now = T
    const run = (items: WorkItem[], min: number): void => {
      for (let i = 0; i < min; i++) s.see(items, (now += MIN))
    }
    run(all.slice(1), 10) // a and the Conductor are gone
    expect(s.more().finished).toEqual({ n: 1, from: T })
    run(all.slice(2), 55) // b as well; a is more than an hour ago
    expect(s.more().finished).toEqual({ n: 1, from: now - 60 * MIN })
    run([all[1], all[2]], 2) // b works again, d ends
    expect(s.more().finished).toEqual({ n: 1, from: now - 60 * MIN })
    run([], 2)
    expect(s.more().finished).toEqual({ n: 4, from: T })
  })
  it('that an hour goes by is no reason to push', () => {
    const { s, w } = setup()
    const d = (w as unknown as { d: Record<string, unknown> }).d
    d.finished = () => true
    d.items = () => [item('a', 'work'), item('b', 'work')]
    w.register(phone)
    d.items = () => [item('a', 'work')]
    const pass = (min: number): void => {
      for (let i = 0; i < min; i++) {
        s.now += MIN
        w.look()
      }
    }
    pass(5)
    expect(w.facts().more!.finished!.n).toBe(1)
    const before = s.sent.length
    pass(60)
    expect(w.facts().more).not.toHaveProperty('finished')
    expect(s.sent.length - before).toBe((60 * MIN) / WORK.heartbeatMs)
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

const sealedOf = (p: WorkPush): string =>
  (p.payload.aps as { 'content-state': { sealed: string } })['content-state'].sealed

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
  it('two hours of a CPU that never rests: it goes along, and causes not one push', () => {
    const run = (cpu?: () => number): { pushes: number; said: (number | undefined)[] } => {
      const m = mac(null)
      ;(m.w as unknown as { d: { cpu?: () => number } }).d.cpu = cpu
      for (let i = 0; i < 120 * 12; i++) {
        m.s.now += 5_000
        m.w.look()
      }
      return {
        pushes: m.s.sent.length,
        said: m.s.sent.map((_, i) => openWork(Buffer.from(phone.key, 'base64'), sealedOf(m.s.sent[i]))!.mac!.cpu)
      }
    }
    let n = 0
    const busy = run(() => n++ % 101)
    expect(busy.pushes).toBe(run().pushes)
    // The first went out before there was a reading; every later one has its own.
    expect(busy.said.slice(1).every((p) => p !== undefined)).toBe(true)
    expect(new Set(busy.said.slice(1)).size).toBeGreaterThan(5)
  })
  it('the CPU: only while something runs, never in the clear, and gone on the last words', () => {
    const m = mac({ percent: 64, pluggedIn: false })
    const d = (m.w as unknown as { d: { cpu: () => number | undefined } }).d
    d.cpu = () => 42
    expect(m.w.facts().mac).toEqual({ battery: { percent: 64, pluggedIn: false }, cpu: 42 })
    const reg = { ...phone, at: 1 } as WorkRegistration
    const open = (p: WorkPush): unknown => openWork(Buffer.from(phone.key, 'base64'), sealedOf(p))
    const push = workPush(reg, m.w.facts(), 'update', 5)
    expect(open(push)).toMatchObject({ mac: { cpu: 42 } })
    expect(JSON.stringify(push).replace(sealedOf(push), '')).not.toMatch(/cpu|42/i)
    expect(open(workPush(reg, m.w.facts(), 'end', 10))).not.toHaveProperty('mac')
    expect(open(startPush({ ...phone, id: 'k' } as WorkStandby, m.w.facts()))).not.toHaveProperty('mac')
    d.cpu = () => undefined
    expect(m.w.facts().mac).not.toHaveProperty('cpu')
    d.cpu = () => 42
    m.w.leaving()
    expect(m.last()).toMatchObject({ away: true })
    expect(m.last().mac).not.toHaveProperty('cpu')
    const idle = mac(null)
    ;(idle.w as unknown as { d: { cpu: () => number; count: () => WorkCount } }).d.cpu = () => 42
    ;(idle.w as unknown as { d: { count: () => WorkCount } }).d.count = () => ({ needsYou: 1, working: 0, ready: 0 })
    expect(idle.w.facts().mac).toEqual({})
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

describe('a card that starts while the app is closed', () => {
  const startKey = Buffer.alloc(32, 9)
  const standby = {
    device: 'p1',
    token: 'ef'.repeat(40),
    env: 'production' as const,
    id: 'start-key-1',
    key: startKey.toString('base64')
  }
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  function closed(over: Partial<typeof standby & { card: number; hold: number }> = {}) {
    const s = {
      now: 1_900_000_000_000,
      count: { needsYou: 0, working: 0, ready: 0 } as WorkCount,
      up: true,
      paired: true,
      open: false,
      counted: 0,
      sent: [] as WorkPush[],
      cards: [] as WorkRegistration[],
      kept: [] as WorkStandby[]
    }
    const make = (): WorkActivity =>
      new WorkActivity(
        {
          count: () => (s.counted++, s.count),
          push: (p) => (s.up ? (s.sent.push(p), true) : false),
          paired: () => s.paired,
          open: () => s.open,
          battery: () => ({ percent: 50, pluggedIn: true }),
          save: (r) => void (s.cards = r),
          saveStandby: (r) => void (s.kept = r),
          now: () => s.now
        },
        s.cards,
        s.kept
      )
    const box = { w: make() }
    box.w.standby({ ...standby, ...over })
    const work = (working: number): void => {
      s.count = { needsYou: 0, working, ready: 0, chat: 'secret-chat', request: 'secret-request' }
      box.w.note(working > 0)
    }
    const pass = (ms: number): void => {
      for (const end = s.now + ms; s.now < end; ) {
        s.now = Math.min(s.now + 5_000, end)
        box.w.look()
      }
    }
    const starts = (): WorkPush[] => s.sent.filter((p) => (p.payload.aps as { event: string }).event === 'start')
    const card = (): void =>
      box.w.register({ device: 'p1', token: 'cd'.repeat(40), env: 'production', key: standby.key, startedAt: s.now })
    return { s, box, work, pass, starts, card, restart: () => (box.w = make()) }
  }

  it('work begins: one start push, and the card is followed once its address is there', () => {
    const c = closed()
    c.pass(10 * MIN)
    expect(c.s.sent).toHaveLength(0) // idle
    c.work(2)
    c.pass(WORK.settleMs - 5_000)
    expect(c.s.sent).toHaveLength(0) // a short turn is not worth an alert
    c.pass(MIN)
    expect(c.starts()).toHaveLength(1)
    c.pass(3 * 60 * MIN)
    expect(c.s.sent).toHaveLength(1) // no address yet: never a second one
    c.card()
    expect(c.s.sent).toHaveLength(2)
    expect(c.s.sent[1]).toMatchObject({ token: 'cd'.repeat(40), priority: 10 })
    c.pass(WORK.heartbeatMs + 5_000)
    expect(c.s.sent).toHaveLength(3)
    expect(c.starts()).toHaveLength(1)
  })

  it('the push has what Apple asks for, names the key by its id only, and says nothing of the work', () => {
    const c = closed()
    c.work(2)
    c.pass(MIN)
    const p = c.starts()[0]
    const aps = p.payload.aps as Record<string, never>
    expect(p).toMatchObject({ token: standby.token, env: 'production', pushType: 'liveactivity', priority: 10 })
    expect(aps).toMatchObject({
      event: 'start',
      'attributes-type': 'WorkActivityAttributes',
      attributes: { ready: 'start-key-1' },
      'input-push-token': 1,
      alert: { title: 'Superagent', body: 'Open for the latest' }
    })
    // Swift reads a date as seconds since 2001.
    expect((aps.attributes as { startedAt: number }).startedAt).toBeCloseTo(
      Number(aps.timestamp) - 978_307_200,
      -1
    )
    // Without the sealed part: it is random, and any two letters turn up in it now and then.
    const text = JSON.stringify(p).replace((aps['content-state'] as { sealed: string }).sealed, '')
    for (const no of [standby.key, startKey.toString('hex'), 'secret', 'working', 'p1']) expect(text).not.toContain(no)
    expect(JSON.stringify(p).length).toBeLessThan(4096)
    const facts = openWork(startKey, (aps['content-state'] as { sealed: string }).sealed)!
    expect(facts).toMatchObject({ working: 2, chat: 'secret-chat' })
    // Perhaps nobody can follow it: then it must not turn into "Mac offline".
    expect(facts).not.toHaveProperty('mac')
  })

  it('the fixture the phone opens is what this Mac sends', () => {
    const v = JSON.parse(
      readFileSync(join(__dirname, '../../shared/fixtures/companion/work-activity-start.json'), 'utf8')
    )
    const aps = startPush({ ...standby, key: v.key }, v.facts).payload.aps as Record<string, never>
    const sealed = (x: Record<string, { sealed: string }>): string => x['content-state'].sealed
    expect(openWork(Buffer.from(v.key, 'base64'), sealed(v.aps))).toEqual(v.facts)
    expect({ ...aps, 'content-state': 0 }).toEqual({ ...v.aps, 'content-state': 0 })
  })

  it('not while the app is open, which starts its own, nor right after it was left', () => {
    const c = closed()
    c.s.open = true
    c.work(1)
    c.pass(10 * MIN)
    expect(c.s.sent).toHaveLength(0)
    c.s.open = false
    c.pass(WORK.settleMs - 5_000)
    expect(c.s.sent).toHaveLength(0) // the address of the card it started may still be on its way
    c.pass(MIN)
    expect(c.starts()).toHaveLength(1)
  })

  it('a card the phone started itself, whose address never came, gets no second one', () => {
    const c = closed({ card: 1_900_000_000_000 })
    c.work(1)
    c.pass(60 * MIN)
    expect(c.s.sent).toHaveLength(0)
    c.box.w.standby(standby) // the phone: no card is there
    c.pass(MIN)
    expect(c.starts()).toHaveLength(1)
  })

  it('the phone names the followed card at every sync: its end still frees the next start', () => {
    const c = closed()
    c.work(1)
    c.pass(MIN)
    c.card()
    c.box.w.standby({ ...standby, card: c.s.now })
    c.work(0)
    c.pass(20 * MIN)
    c.work(1)
    c.pass(MIN)
    expect(c.starts()).toHaveLength(2)
  })

  it('swiped away: nothing for the same work, a new card for the next', () => {
    const c = closed()
    c.work(1)
    const since = c.s.now
    c.box.w.standby({ ...standby, hold: since })
    c.pass(5 * 60 * MIN)
    expect(c.s.sent).toHaveLength(0)
    c.work(0)
    c.pass(MIN)
    c.work(1)
    c.pass(MIN)
    expect(c.starts()).toHaveLength(1)
  })

  it('finished and ended: the next work brings a new one', () => {
    const c = closed()
    c.work(1)
    c.pass(MIN)
    c.card()
    c.work(0)
    c.pass(WORK.keepFinishedMs + MIN)
    expect((c.s.sent.at(-1)!.payload.aps as { event: string }).event).toBe('end')
    c.pass(60 * MIN)
    expect(c.starts()).toHaveLength(1)
    c.work(1)
    c.pass(MIN)
    expect(c.starts()).toHaveLength(2)
  })

  it('work of more than eight hours: the old card goes at once and the next one follows', () => {
    const c = closed()
    c.work(1)
    c.pass(MIN)
    c.card()
    c.pass(WORK.endMs + 2 * MIN)
    const events = c.s.sent.map((p) => (p.payload.aps as { event: string }).event)
    expect(events.slice(events.indexOf('end'))).toEqual(['end', 'start'])
    const end = c.s.sent[events.indexOf('end')].payload.aps as Record<string, number>
    expect(end['dismissal-date']).toBeLessThan(end.timestamp)
  })

  it('a card nobody can follow (force quit) blocks the next start until iOS has taken it away', () => {
    const c = closed()
    for (let i = 0; i < 11; i++) {
      c.work(1)
      c.pass(30 * MIN)
      c.work(0)
      c.pass(30 * MIN)
    }
    expect(c.starts()).toHaveLength(1)
    c.work(1)
    c.pass(2 * 60 * MIN)
    expect(c.starts()).toHaveLength(2)
  })

  it('work that comes and goes does not use up what iOS allows', () => {
    const c = closed()
    c.work(1)
    c.pass(MIN)
    for (let i = 0; i < 5; i++) {
      c.box.w.standby(standby) // the phone: no card is there (any more)
      c.work(0)
      c.pass(MIN)
      c.work(1)
      c.pass(MIN)
    }
    expect(c.starts().length).toBeLessThanOrEqual(2)
  })

  describe('after the review (#906)', () => {
    const DAY = 24 * 60 * MIN

    it('2: a phone that says nothing for days (removed while the Mac was off) is forgotten, working or idle', () => {
      const busy = closed()
      busy.work(1)
      busy.pass(7 * DAY)
      expect(busy.starts().length).toBeLessThanOrEqual(7) // not two a day for ever
      const sent = busy.s.sent.length
      busy.pass(DAY)
      expect(busy.s.sent).toHaveLength(sent)
      expect(busy.s.kept).toEqual([])
      const idle = closed()
      idle.pass(WORK.standbyMs - MIN)
      expect(idle.s.kept).toHaveLength(1)
      idle.pass(2 * MIN)
      expect(idle.s.kept).toEqual([])
    })
    it('2: it counts from the last word of the phone, also over a restart', () => {
      const c = closed()
      c.pass(2 * DAY)
      c.box.w.standby(standby)
      c.pass(2 * DAY)
      c.restart()
      c.pass(MIN)
      expect(c.s.kept).toHaveLength(1)
      c.card() // woken by a start, the app hands over an address: it is there
      c.box.w.forget('p1')
      c.pass(2 * DAY)
      expect(c.s.kept).toHaveLength(1)
      c.pass(2 * DAY)
      expect(c.s.kept).toEqual([])
    })
    it('4: a phone that is not paired gets no place, and keeps none over a restart', () => {
      const c = closed()
      c.s.paired = false
      c.restart()
      expect(c.s.kept).toEqual([])
      c.box.w.standby(standby) // its last request was still being answered
      expect(c.s.kept).toEqual([])
    })
    it('5: a start that went into a dead link is sent once more over the new one, and only once', () => {
      const c = closed()
      c.work(1)
      c.pass(MIN)
      expect(c.starts()).toHaveLength(1)
      c.box.w.linked()
      c.pass(WORK.startGapMs)
      expect(c.starts()).toHaveLength(2)
      for (let i = 0; i < 20; i++) {
        c.box.w.linked()
        c.pass(MIN)
      }
      c.pass(5 * 60 * MIN)
      expect(c.starts()).toHaveLength(2)
      // Long before the new link: it did arrive.
      const old = closed()
      old.work(1)
      old.pass(10 * MIN)
      old.box.w.linked()
      old.pass(5 * 60 * MIN)
      expect(old.starts()).toHaveLength(1)
      // The card the app started itself is not a start of ours.
      const own = closed({ card: 1_900_000_000_000 })
      own.work(1)
      own.box.w.linked()
      own.pass(60 * MIN)
      expect(own.starts()).toHaveLength(0)
    })
    it.each([true, false])('6: a clock set a year ahead and back holds nothing up (address heard: %s)', (heard) => {
      const c = closed()
      c.s.now += 365 * DAY
      c.box.w.jumped()
      c.box.w.standby(standby)
      c.work(1)
      c.pass(5 * MIN)
      expect(c.starts()).toHaveLength(1)
      if (heard) {
        c.card()
        c.box.w.forget('p1')
      }
      c.s.now -= 365 * DAY
      c.box.w.note(true)
      // Unheard: the twelve hours count from now, as the age of that card is not known.
      c.pass(heard ? 11 * MIN : WORK.unheardMs + MIN)
      expect(c.starts()).toHaveLength(2)
    })
    it('6: the clock set back while the same work goes on, with no agent starting or stopping', () => {
      const c = closed()
      c.s.now += 365 * DAY
      c.work(1)
      c.s.now -= 365 * DAY
      c.pass(2 * MIN)
      expect(c.starts()).toHaveLength(1)
    })
    it('7: a swipe outlives a restart of the Mac for its two hours, then the work has a card again', () => {
      const c = closed()
      c.work(1)
      const since = c.s.now
      c.pass(MIN)
      c.box.w.standby({ ...standby, hold: since })
      c.pass(30 * MIN)
      c.restart()
      c.work(1)
      c.pass(60 * MIN)
      c.box.w.standby({ ...standby, hold: since }) // said again: not two hours more
      c.pass(28 * MIN)
      expect(c.starts()).toHaveLength(1)
      c.pass(5 * MIN)
      expect(c.starts()).toHaveLength(2)
    })
    it('7: also when the phone tells of the swipe only after the restart', () => {
      const c = closed()
      c.work(1)
      const since = c.s.now
      c.pass(MIN)
      c.restart()
      c.work(1)
      c.pass(2 * MIN)
      c.box.w.standby({ ...standby, hold: since })
      c.pass(119 * MIN)
      expect(c.starts()).toHaveLength(1)
      c.pass(3 * MIN)
      expect(c.starts()).toHaveLength(2)
    })
  })

  it('the phone repeats itself at every sync: nothing is written for it', () => {
    const c = closed()
    const first = c.s.kept
    c.s.now += MIN
    c.box.w.standby(standby)
    expect(c.s.kept).toBe(first)
  })

  it('a question that only waits starts nothing', () => {
    const c = closed()
    c.s.count = { needsYou: 1, working: 0, ready: 0, chat: 'x', request: 'r' }
    c.box.w.note(false)
    c.pass(60 * MIN)
    expect(c.s.sent).toHaveLength(0)
  })

  it('turned off or removed: the token and the key are forgotten', () => {
    const off = closed()
    off.box.w.forget('p1', undefined, true)
    expect(off.s.kept).toEqual([])
    off.work(1)
    off.pass(MIN)
    expect(off.s.sent).toHaveLength(0)
    const removed = closed()
    removed.s.paired = false
    removed.work(1)
    removed.pass(MIN)
    expect(removed.s.sent).toHaveLength(0)
    expect(removed.s.kept).toEqual([])
    // Only the card is gone: the phone still wants the next one.
    const gone = closed()
    gone.box.w.forget('p1')
    expect(gone.s.kept).toHaveLength(1)
  })

  it('kept over a restart of Superagent, with the start it already sent', () => {
    const c = closed()
    c.work(1)
    c.pass(MIN)
    c.restart()
    c.work(1)
    c.pass(30 * MIN)
    expect(c.starts()).toHaveLength(1)
    const d = closed()
    d.restart()
    d.work(1)
    d.pass(5 * MIN)
    expect(d.starts()).toHaveLength(1)
  })

  it('no relay link at that moment: tried again; asleep: nothing', () => {
    const c = closed()
    c.s.up = false
    c.work(1)
    c.pass(MIN)
    c.s.up = true
    c.pass(MIN)
    expect(c.starts()).toHaveLength(1)
    const z = closed()
    z.work(1)
    z.box.w.leaving()
    z.pass(MIN)
    expect(z.s.sent).toHaveLength(0)
  })

  it('a waiting phone costs nothing: no count while nothing can start', () => {
    const c = closed()
    c.pass(60 * MIN)
    expect(c.s.counted).toBe(0)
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

  it('the CPU goes along with the answer, while something runs', async () => {
    h.cpu = 42
    h.busy = [['one', 'x']]
    expect(await facts()).toMatchObject({ working: 1, mac: { cpu: 42 } })
    h.busy = []
    expect((await facts()).mac).not.toHaveProperty('cpu')
    h.cpu = undefined
  })

  it('a tap is told every session, an incognito chat never, and no percent where none is known', async () => {
    h.busy = [['one', 'x'], ['main', 'w'], ['hidden', 'x']]
    h.secret.add('hidden')
    h.cpu = 30
    const got = (await workActivityRpc('activity.sessions', {}, 'p1')) as unknown as { result: Record<string, unknown> }
    expect(got.result).toMatchObject({ working: 1, needsYou: 0, cpu: 30, projects: [{ id: 'x', n: 1, q: 0 }] })
    expect(got.result.sessions).toMatchObject([
      { chat: 'one', project: 'x', title: 'Title of one', state: 'work' },
      { chat: 'main', project: 'w', title: 'Conductor', main: true }
    ])
    expect(JSON.stringify(got)).not.toMatch(/hidden|"c":/)
    h.busy = []
    h.cpu = undefined
  })

  it('a long title is never cut through an emoji: the phone could not read the whole list', async () => {
    const long = 'x'.repeat(198) + '😀'.repeat(20)
    expect(long.slice(0, 199).isWellFormed()).toBe(false)
    h.busy = [[long, 'x']]
    const got = (await workActivityRpc('activity.sessions', {}, 'p1')) as unknown as { result: { sessions: { title: string }[] } }
    const { title } = got.result.sessions[0]
    expect([...title].length).toBe(200)
    expect(title.isWellFormed() && title.endsWith('…')).toBe(true)
    h.busy = []
  })

  it('a phone waits for a start: kept sealed under a main-only name, looked for only when work runs, forgotten when off', async () => {
    const NAME = 'companion.workActivityStart'
    const ask = (method: string, params: unknown): Promise<unknown> => workActivityRpc(method, params, 'p1')
    const ready = { token: 'ef'.repeat(40), env: 'production', id: 'k1', key: Buffer.alloc(32, 9).toString('base64') }
    expect(await ask('activity.standby', { ...ready, key: 'AA==' })).toMatchObject({ ok: false })
    expect(await ask('activity.standby', { ...ready, id: '' })).toMatchObject({ ok: false })
    expect(await ask('activity.standby', { ...ready, hold: 5 })).toMatchObject({ ok: true })
    expect(JSON.parse(Buffer.from(h.kv.get(NAME)!, 'base64').toString('utf8'))[0]).toMatchObject({
      device: 'p1',
      id: 'k1',
      hold: 5
    })
    expect(isMainOwnedKey(NAME)).toBe(true)
    await ask('activity.forget', {})
    expect(h.kv.get(NAME)).toBeTruthy()
    expect(workActivityCards()).toBe(0) // no card is up: the battery is left alone
    await ask('activity.forget', { all: true })
    expect(h.kv.get(NAME)).toBe('')
    // Removed on the Mac: both keys go at once, not when the next start would be due.
    await ask('activity.standby', ready)
    await ask('activity.register', { token: phone.token, env: phone.env, key: phone.key })
    workActivityRevoked('p1')
    expect([h.kv.get(NAME), h.kv.get('companion.workActivity')]).toEqual(['', ''])
  })
  it('a tap on the card is told exactly what the number counted, and the facts say the same number', async () => {
    startWorkActivity(() => true)
    h.busy = [['solo', 'x']]
    h.gates.add('solo')
    const got = await workActivityRpc('activity.needs', {}, 'p1')
    const facts = await workActivityRpc('activity.facts', {}, 'p1')
    h.busy = []
    h.gates.clear()
    const needs = (got as { result: { needs: WorkNeed[] } }).result.needs
    expect(needs).toMatchObject([
      { chat: 'solo', request: 'r1', plain: true },
      { chat: 'solo', request: 'r2', plain: true }
    ])
    expect(facts).toMatchObject({ ok: true, result: { needsYou: 2, more: { permissions: 2, asked: 5 } } })
  })
  it('a key’s or a login’s request outlives its turn and still needs you, never an incognito chat’s', async () => {
    startWorkActivity(() => true)
    h.busy = []
    h.gates.clear()
    h.secret.add('hidden')
    h.workers.add('agent')
    for (const [id, chat, o] of [
      ['gate-1', 'solo', { outlives: true }],
      ['key-1', 'boxed', {}],
      ['gate-2', 'hidden', { outlives: true }],
      ['gate-3', 'agent', { outlives: true }], // its project's list has it
      ['gate-4', 'ended', {}] // an ordinary permission goes with its turn
    ] as const)
      approvals.open(id, chat, 'x', 5, o)
    const needs = async (): Promise<string[]> =>
      ((await workActivityRpc('activity.needs', {}, 'p1')) as unknown as { result: { needs: WorkNeed[] } }).result.needs.map((n) => n.chat)
    try {
      expect([...new Set(await needs())]).toEqual(['solo', 'boxed'])
      expect((await facts()).needsYou).toBe((await needs()).length)
      // The turn runs on beside the key box: the same once, not at work as well.
      h.busy = [['boxed', 'x']]
      expect([...new Set(await needs())].sort()).toEqual(['boxed', 'solo'])
      expect((await facts()).working).toBe(0)
      h.busy = []
      approvals.end('gate-1')
      approvals.end('key-1')
      expect(await facts()).toMatchObject({ needsYou: 0 })
    } finally {
      for (const id of ['gate-1', 'key-1', 'gate-2', 'gate-3', 'gate-4']) approvals.end(id)
      h.workers.delete('agent')
      h.secret.delete('hidden')
    }
  })
})
