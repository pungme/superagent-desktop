import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentJobs, createSpawnQueue, loadSample, setGateView } from './conductor-load'
import { QUEUE_GAP_MS } from '../shared/conductor-load'

afterEach(() => {
  vi.useRealTimers()
  delete process.env.COVE_E2E_LOAD
  setGateView({ jobs: () => [], holdBack: () => true })
})

describe('the fake load source', () => {
  it('reads the load (and cores) from COVE_E2E_LOAD each time', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'load-')), 'load')
    process.env.COVE_E2E_LOAD = f
    expect(loadSample().load1).toBe(0) // no file yet: calm
    writeFileSync(f, '89 18')
    expect(loadSample()).toEqual({ load1: 89, cores: 18, busy: true })
    // Between the lines it stays busy (hysteresis), below 1.5 × it is calm again.
    writeFileSync(f, '35 18')
    expect(loadSample().busy).toBe(true)
    writeFileSync(f, '3.5 18')
    expect(loadSample()).toEqual({ load1: 3.5, cores: 18, busy: false })
    writeFileSync(f, '35 18')
    expect(loadSample().busy).toBe(false) // 1.9 × from calm: not busy yet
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
