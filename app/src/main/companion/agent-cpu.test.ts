import { describe, expect, it } from 'vitest'
import { execFileSync, spawn } from 'node:child_process'
import { AgentCpu, parseCpuProcs, type CpuProc } from './agent-cpu'

const p = (pid: number, ppid: number, sec: number, start = 's'): CpuProc => ({ pid, ppid, sec, start })

function meter(roots: Record<string, number[]>, cores = 10) {
  const s = { now: 1_000_000, procs: [] as CpuProc[] | null, roots, reads: 0 }
  const m = new AgentCpu(() => new Map(Object.entries(s.roots)), async () => (s.reads++, s.procs), () => s.now, cores)
  const look = async (procs: CpuProc[] | null, after = 5000): Promise<void> => {
    s.now += after
    s.procs = procs
    await m.look()
  }
  return { s, m, look }
}

describe('what each agent uses of the Mac', () => {
  it('its process and everything under it, in percent of all cores', async () => {
    const { m, look } = meter({ a: [10], b: [20] })
    await look([p(1, 0, 900), p(10, 1, 100), p(11, 10, 50), p(20, 1, 7), p(99, 1, 500)])
    expect(m.percent('a')).toBeUndefined() // one look says nothing
    // 5 s of 10 cores are 50 s: 5 + 15 of them are 40 %.
    await look([p(1, 0, 950), p(10, 1, 105), p(11, 10, 65), p(20, 1, 7.25), p(99, 1, 530)])
    expect(m.percent('a')).toBe(40)
    expect(m.percent('b')).toBe(0.5)
    expect(m.percent('nobody')).toBeUndefined()
  })
  it('what began since counts from its beginning, and stays its agent’s when its parent ends', async () => {
    const { m, look } = meter({ a: [10] })
    await look([p(10, 1, 0)])
    await look([p(10, 1, 0), p(12, 10, 1), p(13, 12, 4)])
    expect(m.percent('a')).toBe(10)
    await look([p(10, 1, 0), p(13, 1, 9)]) // handed to launchd
    expect(m.percent('a')).toBe(10)
    await look([p(10, 1, 0), p(13, 1, 30, 'another start')]) // the number was given to a stranger
    expect(m.percent('a')).toBeLessThan(10)
  })
  it('the last half minute, not the whole life', async () => {
    const { m, look } = meter({ a: [10] })
    for (let i = 0; i <= 6; i++) await look([p(10, 1, i * 50)])
    expect(m.percent('a')).toBe(100)
    for (let i = 0; i < 6; i++) await look([p(10, 1, 300)])
    expect(m.percent('a')).toBe(0)
  })
  it('no number when it cannot be told: one process for two, gone, silent, asleep, unreadable', async () => {
    const two = meter({ a: [10], b: [10], c: [30] })
    for (const sec of [1, 2]) await two.look([p(10, 1, sec), p(30, 1, sec)])
    expect([two.m.percent('a'), two.m.percent('b'), two.m.percent('c')]).toEqual([undefined, undefined, 2])
    await two.look([p(10, 1, 3)])
    expect(two.m.percent('c')).toBeUndefined()
    const one = meter({ a: [10] })
    for (const sec of [1, 2]) await one.look([p(10, 1, sec)])
    await one.look(null)
    expect(one.m.percent('a')).toBe(2) // still from a moment ago
    one.s.now += 20_001
    expect(one.m.percent('a')).toBeUndefined()
    await one.look([p(10, 1, 500)], 0) // after the silence it begins anew
    expect(one.m.percent('a')).toBeUndefined()
  })
  it('without an agent nothing is read, and not more often than wanted', async () => {
    const { s, look, m } = meter({ a: [] })
    await look([])
    expect(s.reads).toBe(0)
    s.roots = { a: [10] }
    await look([p(10, 1, 1)])
    await Promise.all([m.look(), m.look()])
    await look([p(10, 1, 1)], 1000)
    expect(s.reads).toBe(1)
  })
  it('reads the lines of ps', () => {
    expect(parseCpuProcs('    1     0 261:20.06 Fri Jan  1 09:00:00 2027\n  341     1   1-02:03:04.50 Fri Jan  1 09:00:01 2027\nnonsense')).toEqual([
      { pid: 1, ppid: 0, sec: 261 * 60 + 20.06, start: 'Fri Jan  1 09:00:00 2027' },
      { pid: 341, ppid: 1, sec: 86400 + 2 * 3600 + 3 * 60 + 4.5, start: 'Fri Jan  1 09:00:01 2027' }
    ])
  })
  it('asked for the first time it looks twice, and has a number', async () => {
    let t = 0
    const m = new AgentCpu(() => new Map([['a', [10]]]), async () => [p(10, 1, (t += 1000) / 2000)], () => t, 1)
    await m.fresh()
    expect(m.percent('a')).toBe(50)
  })
  /** Against what the system counted for the same process, not against a speed: a busy Mac gives it little, or late. */
  it.runIf(process.platform === 'darwin')('a real process that keeps one core busy, started by another', async () => {
    const child = spawn('/bin/sh', ['-c', 'while :; do :; done & wait'], { detached: true })
    /** CPU seconds of the two so far, read without the meter. */
    const used = (): number =>
      execFileSync('/bin/ps', ['-axo', 'pgid=,cputime='], { encoding: 'utf8' })
        .split('\n')
        .map((l) => l.trim().split(/\s+/))
        .filter(([group]) => Number(group) === child.pid)
        .reduce((sum, [, time]) => sum + time.split(':').reduce((a, x) => a * 60 + Number(x), 0), 0)
    try {
      let now = 0
      const m = new AgentCpu(() => new Map([['a', [child.pid!]]]), undefined, () => now, 1)
      const first = [used(), 0]
      await m.look()
      first[1] = used()
      // However long that takes: two seconds of work.
      while (used() - first[1] < 2) await new Promise((r) => setTimeout(r, 100))
      // By the meter's clock ten seconds later: one second of work is ten percent.
      now = 10_000
      const second = [used(), 0]
      await m.look()
      second[1] = used()
      const c = m.percent('a')
      // Both its looks fell between ours. Its own process alone, without the one it started, would be 0.
      expect(c).toBeGreaterThanOrEqual((second[0] - first[1]) * 10 - 0.1)
      expect(c).toBeLessThanOrEqual(Math.min(100, (second[1] - first[0]) * 10 + 0.1))
      expect(c).toBeGreaterThan(19)
    } finally {
      process.kill(-child.pid!, 'SIGKILL')
    }
  }, 60_000)
})
