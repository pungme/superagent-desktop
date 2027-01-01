import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const kv = new Map<string, string>()
vi.mock('./store', () => ({
  kvGet: (k: string) => kv.get(k),
  kvSet: (k: string, v: string) => void kv.set(k, v),
  kvDel: (k: string) => void kv.delete(k)
}))

import {
  RUNNING_KEY,
  _resetRestartResumeForTests,
  countResume,
  noteActivity,
  personWrote,
  recordInterrupted,
  restartPending,
  resumeFromSnapshot,
  resumesOf,
  setRunningProbe,
  startRunningSnapshot,
  takeInterrupted,
  type RestartDeps
} from './restart-resume'
import { noteIncognito, resetIncognito } from './incognito-ids'
import { RESTART_STAGGER_MS, type RestartFacts } from '../shared/restart-resume'

const idle: RestartFacts = {
  exists: true,
  closed: false,
  generating: false,
  handMarked: false,
  keepOff: false,
  asks: false,
  resumes: 0
}

describe('the running snapshot', () => {
  beforeEach(() => {
    kv.clear()
    _resetRestartResumeForTests()
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
  })
  afterEach(() => vi.useRealTimers())

  it('an incognito chat and what it promised are not written down', () => {
    noteIncognito('secret')
    setRunningProbe(() => [{ chatId: 'secret', promised: ['zorvexquill'] }, { chatId: 'plain' }] as never)
    startRunningSnapshot()
    expect(kv.get(RUNNING_KEY) ?? '').not.toContain('zorvexquill')
    expect(recordInterrupted(5)).toEqual(['plain'])
    expect(kv.get(RUNNING_KEY)).not.toContain('zorvexquill')
    resetIncognito()
  })

  it('a quit writes the working chats and freezes, so the agents dying after it do not erase them', () => {
    let running = [{ chatId: 'a' }, { chatId: 'b', needsPerson: true }]
    setRunningProbe(() => running)
    startRunningSnapshot()
    expect(recordInterrupted(5)).toEqual(['a', 'b'])
    // killAllAgents: their turns end, the activity hook fires, the heartbeat ticks.
    running = []
    noteActivity()
    vi.advanceTimersByTime(120_000)
    // The updater recorded first, will-quit again: the same note.
    expect(recordInterrupted(9)).toEqual(['a', 'b'])
    expect(takeInterrupted()).toEqual({
      at: 5,
      clean: true,
      chats: [{ chatId: 'a' }, { chatId: 'b', needsPerson: true }]
    })
    // Read once.
    expect(takeInterrupted()).toBeNull()
  })

  it('a crash leaves the last heartbeat: working with no end record', () => {
    let running: { chatId: string }[] = [{ chatId: 'a' }]
    setRunningProbe(() => running)
    startRunningSnapshot()
    vi.advanceTimersByTime(30_000)
    const crashed = JSON.parse(kv.get(RUNNING_KEY)!)
    expect(crashed).toMatchObject({ clean: false, chats: [{ chatId: 'a' }] })
    // A turn ends: within a second the note no longer has it.
    running = []
    noteActivity()
    vi.advanceTimersByTime(1_100)
    expect(kv.has(RUNNING_KEY)).toBe(false)
  })

  it('still honours the note an older build wrote before installing this one', () => {
    kv.set('resumeAfterUpdate', JSON.stringify({ at: 7, chatIds: ['old'] }))
    expect(takeInterrupted()).toEqual({ at: 7, clean: true, chats: [{ chatId: 'old' }] })
    expect(kv.has('resumeAfterUpdate')).toBe(false)
  })

  it('counts automatic resumes per request; the person writing starts again', () => {
    expect(countResume('a')).toBe(1)
    expect(countResume('a')).toBe(2)
    expect(resumesOf('a')).toBe(2)
    personWrote('a')
    expect(resumesOf('a')).toBe(0)
  })
})

describe('resuming on start', () => {
  beforeEach(() => {
    kv.clear()
    _resetRestartResumeForTests()
  })

  function deps(over: Partial<RestartDeps> = {}): RestartDeps & {
    sent: { id: string; worker: boolean; at: number }[]
    slept: number[]
  } {
    let t = 10_000
    const sent: { id: string; worker: boolean; at: number }[] = []
    const slept: number[] = []
    return {
      sent,
      slept,
      now: () => t,
      facts: () => idle,
      isWorker: (id) => id.startsWith('w'),
      send: async (id, worker) => {
        sent.push({ id, worker, at: t })
        return { ok: true }
      },
      loaded: () => false,
      sleep: async (ms) => {
        slept.push(ms)
        t += ms
      },
      ...over
    }
  }

  it('sends each picked chat on, one at a time with a gap, and counts it', async () => {
    const d = deps()
    const snap = {
      at: 9_000,
      clean: true,
      chats: [{ chatId: 'w1' }, { chatId: 'c2' }, { chatId: 'w3', stopped: true }]
    }
    const queuedSeen: boolean[] = []
    d.changed = (id) => queuedSeen.push(restartPending(id, d.now()))
    const done = await resumeFromSnapshot(snap, d)
    expect(done).toEqual(['w1', 'c2'])
    expect(d.sent.map((s) => [s.id, s.worker])).toEqual([
      ['w1', true],
      ['c2', false]
    ])
    expect(d.sent[1].at - d.sent[0].at).toBe(RESTART_STAGGER_MS)
    // The cards said Working from the start (queued), before each was sent.
    expect(queuedSeen.slice(0, 2)).toEqual([true, true])
    expect(resumesOf('w1')).toBe(1)
    expect(resumesOf('w3')).toBe(0)
  })

  it('waits while the Mac is busy before the next one', async () => {
    let busy = 3
    const d = deps({ loaded: () => busy-- > 0 })
    await resumeFromSnapshot({ at: 9_000, clean: true, chats: [{ chatId: 'a' }] }, d)
    expect(d.slept).toEqual([10_000, 10_000, 10_000])
    expect(d.sent).toHaveLength(1)
  })

  it('judges again right before sending: one the person stopped or answered meanwhile is left', async () => {
    let calls = 0
    const d = deps({
      // First look: fine. At its turn: the person already wrote to it (working).
      facts: (id) => (id === 'b' && ++calls > 1 ? { ...idle, generating: true } : idle)
    })
    const done = await resumeFromSnapshot(
      { at: 9_000, clean: false, chats: [{ chatId: 'a' }, { chatId: 'b' }] },
      d
    )
    expect(done).toEqual(['a'])
    expect(restartPending('b', d.now())).toBe(false)
  })

  it('a send that fails is not counted and leaves the card as it was', async () => {
    const d = deps({ send: async () => ({ ok: false }) })
    expect(
      await resumeFromSnapshot({ at: 9_000, clean: true, chats: [{ chatId: 'a' }] }, d)
    ).toEqual([])
    expect(resumesOf('a')).toBe(0)
    expect(restartPending('a', d.now())).toBe(false)
  })

  it('nothing written down: nothing sent', async () => {
    const d = deps()
    expect(await resumeFromSnapshot(null, d)).toEqual([])
    expect(d.sent).toEqual([])
  })

  it('what was promised before the restart is handed to that chat, and only to it', async () => {
    const got: unknown[] = []
    const d = deps({ send: async (id, _w, promised) => (got.push([id, promised]), { ok: true }) })
    await resumeFromSnapshot({ at: d.now(), clean: false, chats: [{ chatId: 'a', promised: ['stop the deploy'] }, { chatId: 'b' }] }, d)
    expect(got).toEqual([['a', ['stop the deploy']], ['b', []]])
  })
})
