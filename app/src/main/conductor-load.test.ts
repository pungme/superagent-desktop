import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentCeiling, agentJobs, createSpawnQueue, macMemory, loadSample, roomNow, setGateView } from './conductor-load'
import { QUEUE_GAP_MS } from '../shared/conductor-load'

afterEach(() => {
  vi.useRealTimers()
  delete process.env.COVE_E2E_LOAD
  delete process.env.COVE_E2E_FREEMEM
  delete process.env.COVE_E2E_MEMPRESSURE
  setGateView({ jobs: () => [], holdBack: () => true })
})

describe('the fake load source', () => {
  it('reads the load (and cores) from COVE_E2E_LOAD each time', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'load-')), 'load')
    process.env.COVE_E2E_LOAD = f
    expect(loadSample().load1).toBe(0) // no file yet: calm
    writeFileSync(f, '89 18')
    expect(loadSample()).toEqual({ load1: 89, cores: 18, busy: true })
    // Between the lines it stays busy (hysteresis), below 1 × it is calm again.
    writeFileSync(f, '22 18')
    expect(loadSample().busy).toBe(true)
    writeFileSync(f, '3.5 18')
    expect(loadSample()).toEqual({ load1: 3.5, cores: 18, busy: false })
    writeFileSync(f, '22 18')
    expect(loadSample().busy).toBe(false) // 1.2 × from calm: not busy yet
  })
})

describe('agent jobs from the gate', () => {
  it("only this project's agents, by their number", () => {
    setGateView({
      jobs: () => [
        { chatId: 'a', kind: 'e2e', state: 'running', since: 1 },
        { chatId: 'other', kind: 'test', state: 'waiting', since: 2 }
      ],
      holdBack: () => true
    })
    expect(agentJobs((id) => (id === 'a' ? '#101' : null))).toEqual([
      { who: '#101', kind: 'e2e', state: 'running', since: 1 }
    ])
  })
})

describe('held spawns', () => {
  it('a spawn held on a busy Mac starts once the load drops, one at a time', async () => {
    vi.useFakeTimers()
    let t = 1_000_000
    let load = 89
    const started: string[] = []
    const q = createSpawnQueue({
      sample: () => ({ load1: load, cores: 18 }),
      holdBack: () => true,
      start: async (s) => {
        started.push(s.chatId)
      },
      now: () => t,
      checkMs: 1000
    })
    expect(q.hold({ chatId: 'a', workspaceId: 'w' })).toBe(1)
    t += 10
    expect(q.hold({ chatId: 'b', workspaceId: 'w' })).toBe(2)
    expect(q.isHeld('a')).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(started).toEqual([]) // still busy
    load = 5
    await vi.advanceTimersByTimeAsync(1000)
    expect(started).toEqual(['a'])
    // The next waits for the one-minute load to catch up with the one just started.
    t += 5000
    await vi.advanceTimersByTimeAsync(5000)
    expect(started).toEqual(['a'])
    t += QUEUE_GAP_MS
    await vi.advanceTimersByTimeAsync(1000)
    expect(started).toEqual(['a', 'b'])
    expect(q.held()).toEqual([])
    q.stop()
  })

  it('release starts one now; drop forgets it (closed)', async () => {
    const started: string[] = []
    const changed: string[] = []
    const q = createSpawnQueue({
      sample: () => ({ load1: 89, cores: 18 }),
      holdBack: () => true,
      start: async (s) => {
        started.push(s.chatId)
      },
      changed: (w) => changed.push(w)
    })
    q.hold({ chatId: 'a', workspaceId: 'w' })
    q.hold({ chatId: 'b', workspaceId: 'w' })
    expect(await q.release('a')).toBe(true)
    expect(await q.release('a')).toBe(false)
    expect(q.drop('b')).toBe(true)
    expect(started).toEqual(['a'])
    expect(q.held()).toEqual([])
    expect(changed.length).toBeGreaterThanOrEqual(3)
    q.stop()
  })
})

describe('room for one more agent (replaces the fixed cap of 4)', () => {
  const setLoad = (text: string): void => {
    const f = join(mkdtempSync(join(tmpdir(), 'room-')), 'load')
    writeFileSync(f, text)
    process.env.COVE_E2E_LOAD = f
  }

  it('calm Mac: 4, 8 and 11 agents working all leave room (the old cap would have queued the 5th)', () => {
    setLoad('4 18')
    for (const active of [4, 5, 8, 11]) expect(roomNow(active)).toEqual({ ok: true })
  })

  it('busy Mac: held, with the real load in the reason', () => {
    setLoad('23 18')
    // 23 is under the 45 busy line: still room. A busy latch needs 2.5 ×.
    expect(roomNow(3).ok).toBe(true)
    setLoad('60 18')
    expect(roomNow(3)).toMatchObject({ ok: false, kind: 'busy', why: 'Mac busy: load 60 on 18 cores' })
    expect(roomNow(3, true).ok).toBe(true) // "start it anyway"
  })

  it("the person's ceiling, from the gate view, and No limit", () => {
    setLoad('4 18')
    setGateView({ jobs: () => [], holdBack: () => true, ceiling: () => 6 })
    expect(agentCeiling()).toBe(6)
    expect(roomNow(5).ok).toBe(true)
    expect(roomNow(6)).toMatchObject({ ok: false, kind: 'ceiling' })
    setGateView({ jobs: () => [], holdBack: () => true, ceiling: () => null })
    expect(roomNow(60).ok).toBe(true)
  })

  it('memory: little available RAM or real pressure holds the next agent', () => {
    setLoad('4 18')
    process.env.COVE_E2E_FREEMEM = '1000'
    expect(macMemory()).toEqual({ availableMb: 1000, pressure: 'normal' })
    expect(roomNow(2)).toMatchObject({ ok: false, kind: 'memory' })
    process.env.COVE_E2E_FREEMEM = '6000'
    expect(roomNow(2).ok).toBe(true)
    process.env.COVE_E2E_MEMPRESSURE = '4'
    expect(roomNow(2)).toMatchObject({ ok: false, kind: 'memory', short: 'memory pressure' })
  })

  it('a held agent starts by itself when the load drops, and one held at the ceiling when one finishes', async () => {
    vi.useFakeTimers()
    const f = join(mkdtempSync(join(tmpdir(), 'room-')), 'load')
    process.env.COVE_E2E_LOAD = f
    writeFileSync(f, '80 18')
    let active = 3
    let t = 5_000_000
    const started: string[] = []
    const q = createSpawnQueue({
      sample: loadSample,
      holdBack: () => true,
      room: () => roomNow(active).ok,
      start: async (s) => {
        started.push(s.chatId)
      },
      now: () => t,
      checkMs: 1000
    })
    q.hold({ chatId: 'a', workspaceId: 'w' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(started).toEqual([]) // busy at 80 on 18
    writeFileSync(f, '5 18')
    await vi.advanceTimersByTimeAsync(1000)
    expect(started).toEqual(['a']) // load dropped: it starts itself
    // At the ceiling, a held agent waits for one to finish (not for the load).
    setGateView({ jobs: () => [], holdBack: () => true, ceiling: () => 3 })
    t += QUEUE_GAP_MS * 2
    q.hold({ chatId: 'b', workspaceId: 'w' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(started).toEqual(['a'])
    active = 2
    await vi.advanceTimersByTimeAsync(1000)
    expect(started).toEqual(['a', 'b'])
    q.stop()
  })
})

it('a look at a queue that has just emptied does nothing (it threw, and nobody caught it)', async () => {
  const q = createSpawnQueue({ sample: () => ({ load1: 1, cores: 8 }), holdBack: () => true, room: () => true, start: async () => undefined })
  q.hold({ chatId: 'a', workspaceId: 'w' })
  q.drop('a')
  await expect(q.check()).resolves.toBeUndefined()
  q.stop()
})
