import { describe, it, expect } from 'vitest'
import { createHeavyGate, MAX_HOLD_MS, MAX_WAIT_MS } from './heavy-gate'

function fake(slots = 2): {
  gate: ReturnType<typeof createHeavyGate>
  tick: (ms: number) => void
  setSlots: (n: number) => void
  changes: string[][]
} {
  let t = 0
  let n = slots
  let timers: { at: number; fn: () => void }[] = []
  const changes: string[][] = []
  const gate = createHeavyGate({
    slots: () => n,
    now: () => t,
    setTimer: (fn, ms) => {
      const x = { at: t + ms, fn }
      timers.push(x)
      return x
    },
    clearTimer: (x) => (timers = timers.filter((y) => y !== x)),
    onChange: (ids) => changes.push(ids)
  })
  const tick = (ms: number): void => {
    const end = t + ms
    for (;;) {
      const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      t = due.at
      timers = timers.filter((x) => x !== due)
      due.fn()
    }
    t = end
  }
  return { gate, tick, setSlots: (v) => (n = v), changes }
}

const job = (
  chatId: string,
  toolUseId = chatId + '-t',
  background = false
): { chatId: string; toolUseId: string; kind: 'build'; background: boolean } => ({
  chatId,
  toolUseId,
  kind: 'build' as const,
  background
})

describe('heavy gate', () => {
  it('runs two at once and queues the rest in order', async () => {
    const { gate, tick } = fake(2)
    const order: string[] = []
    const all = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) =>
      gate.acquire(job(id)).then((v) => order.push(`${id}:${v}`))
    )
    await Promise.resolve()
    expect(gate.running().map((j) => j.chatId)).toEqual(['a', 'b'])
    expect(gate.waiting().map((j) => j.chatId)).toEqual(['c', 'd', 'e', 'f'])
    // A short wait is not shown on the card: only after SHOW_WAIT_MS.
    expect(gate.stateOf('e')).toBeNull()
    expect(gate.shownWaiting()).toEqual([])
    tick(10_000)
    expect(gate.stateOf('e')).toEqual({ slot: 'waiting', kind: 'build', ahead: 2 })
    gate.releaseTool('a-t')
    await Promise.resolve()
    expect(gate.running().map((j) => j.chatId)).toEqual(['b', 'c'])
    for (const id of ['b', 'c', 'd', 'e', 'f']) {
      gate.releaseTool(`${id}-t`)
      await Promise.resolve()
      expect(gate.running().length).toBeLessThanOrEqual(2)
    }
    await Promise.all(all)
    expect(order).toEqual([
      'a:granted',
      'b:granted',
      'c:granted',
      'd:granted',
      'e:granted',
      'f:granted'
    ])
    expect(gate.running()).toEqual([])
  })

  it('a background command keeps its slot until the turn ends', async () => {
    const { gate } = fake(1)
    await gate.acquire(job('a', 'a1', true))
    gate.releaseTool('a1') // its result came back at once
    expect(gate.running().length).toBe(1)
    let got = ''
    void gate.acquire(job('b')).then((v) => (got = v))
    gate.turnEnded('a')
    await Promise.resolve()
    expect(got).toBe('granted')
    expect(gate.stateOf('b')?.slot).toBe('running')
  })

  it('fewer slots while the Mac is loaded: waiting jobs start when the load falls', async () => {
    const { gate, tick, setSlots } = fake(2)
    setSlots(1)
    await gate.acquire(job('a'))
    let got = ''
    void gate.acquire(job('b')).then((v) => (got = v))
    tick(10_000)
    expect(got).toBe('')
    setSlots(2)
    tick(6_000)
    await Promise.resolve()
    expect(got).toBe('granted')
  })

  it('never wedges: a job that waited too long runs anyway, a lost slot is taken back', async () => {
    const { gate, tick } = fake(1)
    await gate.acquire(job('a'))
    let got = ''
    void gate.acquire(job('b')).then((v) => (got = v))
    tick(MAX_WAIT_MS + 6_000)
    await Promise.resolve()
    expect(got).toBe('timeout')
    tick(MAX_HOLD_MS)
    let c = ''
    void gate.acquire(job('c')).then((v) => (c = v))
    tick(6_000)
    await Promise.resolve()
    expect(c).toBe('granted')
  })

  it('a stopped agent gives back its slot and leaves the queue', async () => {
    const { gate, changes } = fake(1)
    await gate.acquire(job('a'))
    let got = ''
    void gate.acquire(job('b')).then((v) => (got = v))
    gate.releaseChat('b')
    await Promise.resolve()
    expect(got).toBe('granted')
    expect(gate.waiting()).toEqual([])
    gate.releaseChat('a')
    expect(gate.running()).toEqual([])
    expect(changes.flat()).toContain('a')
  })
})

describe('heavy gate: failure paths', () => {
  it('an agent killed while holding a slot gives it back (its exit), and the next one runs', async () => {
    const { gate } = fake(1)
    await gate.acquire(job('crashed'))
    let got = ''
    void gate.acquire(job('next')).then((v) => (got = v))
    gate.releaseChat('crashed') // agentBus 'exit'
    await Promise.resolve()
    expect(got).toBe('granted')
    expect(gate.running().map((j) => j.chatId)).toEqual(['next'])
  })

  it('a hook request that dies while waiting leaves the queue (cancel), even for a background job', async () => {
    const { gate } = fake(1)
    await gate.acquire(job('a'))
    void gate.acquire(job('b', 'b1', true))
    void gate.acquire(job('c'))
    gate.cancel('b1')
    expect(gate.waiting().map((j) => j.chatId)).toEqual(['c'])
    gate.cancel('a-t')
    await Promise.resolve()
    expect(gate.running().map((j) => j.chatId)).toEqual(['c'])
  })

  it('no starvation: first come, first served, whoever asks later', async () => {
    const { gate } = fake(1)
    await gate.acquire(job('a'))
    const order: string[] = []
    for (const id of ['b', 'c', 'd']) void gate.acquire(job(id)).then(() => order.push(id))
    for (const id of ['a', 'b', 'c']) {
      gate.releaseTool(`${id}-t`)
      await Promise.resolve()
      // a newcomer arrives each time a slot frees: it still queues behind the ones waiting
      if (id === 'a') void gate.acquire(job('late')).then(() => order.push('late'))
    }
    gate.releaseTool('d-t')
    await Promise.resolve()
    expect(order).toEqual(['b', 'c', 'd', 'late'])
  })

  it('"Run now" lets a stuck queue through at once', async () => {
    const { gate } = fake(1)
    await gate.acquire(job('stuck'))
    let got = ''
    void gate.acquire(job('mine')).then((v) => (got = v))
    expect(gate.skip('mine')).toBe(true)
    await Promise.resolve()
    expect(got).toBe('granted')
    expect(gate.skip('nobody')).toBe(false)
  })

  it('a restart starts with every slot free (nothing is kept on disk)', async () => {
    const first = fake(1)
    await first.gate.acquire(job('a'))
    const after = fake(1) // a new process: a new gate
    expect(after.gate.running()).toEqual([])
    expect(await after.gate.acquire(job('b'))).toBe('granted')
  })
})

describe('heavy gate: the settings apply live', () => {
  it('a limit only while busy; a larger limit or hold back off lets the waiting jobs go at once', async () => {
    const { governorNow } = await import('../shared/heavy-jobs')
    let settings: import('../shared/heavy-jobs').GovernorSettings = {
      holdBack: true,
      slots: 'auto',
      maxAgents: 12
    }
    let load = 30 // busy on 18 cores (1.7 ×), not overloaded
    const gate = createHeavyGate({ slots: () => governorNow(settings, 18, load).slots })
    await gate.acquire(job('a'))
    await gate.acquire(job('b'))
    let c = ''
    let d = ''
    void gate.acquire(job('c')).then((v) => (c = v))
    void gate.acquire(job('d')).then((v) => (d = v))
    await Promise.resolve()
    expect(gate.running().length).toBe(2) // busy: automatic is 2 on 18 cores
    settings = { holdBack: true, slots: 3, maxAgents: 12 }
    gate.recheck()
    await Promise.resolve()
    expect(c).toBe('granted')
    expect(d).toBe('')
    load = 20 // 1.1 ×: not busy (no latch here): no limit
    gate.recheck()
    await Promise.resolve()
    expect(d).toBe('granted')
    load = 238
    settings = { holdBack: false, slots: 'auto', maxAgents: 12 }
    expect(await gate.acquire(job('e'))).toBe('granted') // hold back off: nothing queues
  })
})

describe('heavy gate: a permission prompt does not hold a slot', () => {
  it('the slot goes back while the person decides, and is taken again (in turn) on yes', async () => {
    const { gate } = fake(1)
    await gate.acquire(job('asking'))
    let other = ''
    void gate.acquire(job('other')).then((v) => (other = v))
    const paused = gate.pauseChat('asking')
    await Promise.resolve()
    expect(other).toBe('granted') // nobody waits on the prompt
    expect(paused.map((j) => j.chatId)).toEqual(['asking'])
    let again = ''
    void gate.acquire(paused[0]).then((v) => (again = v)) // yes: back in the queue
    await Promise.resolve()
    expect(again).toBe('')
    gate.releaseTool('other-t')
    await Promise.resolve()
    expect(again).toBe('granted')
  })
  it('a background job of the same chat keeps its slot', async () => {
    const { gate } = fake(2)
    await gate.acquire(job('a', 'bg', true))
    await gate.acquire(job('a', 'fg'))
    expect(gate.pauseChat('a').map((j) => j.toolUseId)).toEqual(['fg'])
    expect(gate.running().map((j) => j.toolUseId)).toEqual(['bg'])
  })
})

const kjob = (
  chatId: string,
  kind: import('../shared/heavy-jobs').HeavyKind,
  windowed = kind === 'e2e'
) => ({
  chatId,
  toolUseId: 'tu-' + chatId,
  kind,
  background: false,
  windowed
})

describe('heavy gate: kind caps and ungated kinds (load-policy.ts)', () => {
  it('two headless e2e runs at once, a third waits (no slot limit needed)', async () => {
    const { gate } = fake(Infinity)
    expect(await gate.acquire(kjob('h1', 'e2e', false))).toBe('granted')
    expect(await gate.acquire(kjob('h2', 'e2e', false))).toBe('granted')
    let h3 = ''
    void gate.acquire(kjob('h3', 'e2e', false)).then((v) => (h3 = v))
    await Promise.resolve()
    expect(h3).toBe('')
    expect(await gate.acquire(kjob('t1', 'test'))).toBe('granted')
    gate.releaseTool('tu-h1')
    await Promise.resolve()
    expect(h3).toBe('granted')
  })

  it('one windowed e2e and one Xcode build at a time, while other kinds run', async () => {
    const { gate } = fake(4)
    expect(await gate.acquire(kjob('e1', 'e2e'))).toBe('granted')
    let e2 = ''
    void gate.acquire(kjob('e2', 'e2e')).then((v) => (e2 = v))
    await Promise.resolve()
    expect(e2).toBe('') // a second e2e waits, though 3 slots are free
    // …and does not hold up the suite and the iOS build behind it.
    expect(await gate.acquire(kjob('t1', 'test'))).toBe('granted')
    expect(await gate.acquire(kjob('x1', 'xcode'))).toBe('granted')
    let x2 = ''
    void gate.acquire(kjob('x2', 'xcode')).then((v) => (x2 = v))
    await Promise.resolve()
    expect(x2).toBe('')
    gate.releaseTool('tu-e1')
    await Promise.resolve()
    expect(e2).toBe('granted')
    expect(x2).toBe('')
  })

  it('a typecheck never waits and takes no slot', async () => {
    const { gate } = fake(1)
    expect(await gate.acquire(kjob('a', 'test'))).toBe('granted')
    expect(await gate.acquire(kjob('tc1', 'typecheck'))).toBe('granted')
    expect(await gate.acquire(kjob('tc2', 'typecheck'))).toBe('granted')
    let b = ''
    void gate.acquire(kjob('b', 'build')).then((v) => (b = v))
    await Promise.resolve()
    expect(b).toBe('') // the one slot is the suite's; typechecks did not use it
    gate.releaseTool('tu-tc1')
    gate.releaseTool('tu-tc2')
    await Promise.resolve()
    expect(b).toBe('')
    gate.releaseTool('tu-a')
    await Promise.resolve()
    expect(b).toBe('granted')
  })
})

describe('heavy gate: an idle Mac never keeps a job waiting', () => {
  const idleGate = (slots: number, idle: { v: boolean }) => {
    let t = 0
    let timers: { at: number; fn: () => void }[] = []
    const gate = createHeavyGate({
      slots: () => slots,
      idle: () => idle.v,
      now: () => t,
      setTimer: (fn, ms) => {
        const x = { at: t + ms, fn }
        timers.push(x)
        return x
      },
      clearTimer: (x) => (timers = timers.filter((y) => y !== x))
    })
    const tick = (ms: number): void => {
      const end = t + ms
      for (;;) {
        const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        t = due.at
        timers = timers.filter((x) => x !== due)
        due.fn()
      }
      t = end
    }
    return { gate, tick }
  }

  it('low load and a full slot count still admit the job', async () => {
    const idle = { v: true } // load 4 on 18 cores
    const { gate } = idleGate(2, idle)
    expect(await gate.acquire(kjob('a', 'test'))).toBe('granted')
    expect(await gate.acquire(kjob('b', 'build'))).toBe('granted')
    // Both slots are taken, the Mac is idle: the third goes in at once.
    expect(await gate.acquire(kjob('c', 'test'))).toBe('granted')
    expect(gate.running().length).toBe(3)
    expect(gate.waiting().length).toBe(0)
  })

  it('past the slots, one more every few seconds while idle (the load lags), and none once it climbs', async () => {
    const idle = { v: true }
    const { gate, tick } = idleGate(1, idle)
    await gate.acquire(kjob('a', 'test'))
    expect(await gate.acquire(kjob('b', 'test'))).toBe('granted') // burst
    let c = ''
    let d = ''
    void gate.acquire(kjob('c', 'test')).then((v) => (c = v))
    void gate.acquire(kjob('d', 'test')).then((v) => (d = v))
    await Promise.resolve()
    expect(c).toBe('') // within the gap
    tick(5_000)
    await Promise.resolve()
    expect(c).toBe('granted')
    expect(d).toBe('')
    idle.v = false // the load climbed over 1 × cores: back to the slots
    tick(5_000)
    await Promise.resolve()
    expect(d).toBe('')
  })

  it('even the one-at-a-time kinds do not wait on an idle Mac', async () => {
    const idle = { v: false }
    const { gate, tick } = idleGate(Infinity, idle)
    expect(await gate.acquire(kjob('x1', 'xcode'))).toBe('granted')
    let x2 = ''
    void gate.acquire(kjob('x2', 'xcode')).then((v) => (x2 = v))
    await Promise.resolve()
    expect(x2).toBe('') // load over 1 × cores: one iOS build at a time
    idle.v = true // the load fell under the cores
    tick(5_000)
    await Promise.resolve()
    expect(x2).toBe('granted')
  })

  it('never waits more than 2 minutes, and is marked late', async () => {
    const { gate, tick } = idleGate(1, { v: false })
    await gate.acquire(kjob('a', 'test'))
    let b = ''
    void gate.acquire(kjob('b', 'test')).then((v) => (b = v))
    tick(115_000)
    await Promise.resolve()
    expect(b).toBe('')
    tick(5_000)
    await Promise.resolve()
    expect(b).toBe('timeout')
    expect(gate.stateOf('b')).toEqual({ slot: 'running', kind: 'test', ahead: 0, late: true })
  })
})

describe('heavy gate: limits that hold under load (2026-12-01, "6 of 2 in use")', () => {
  const gateWith = (
    slots: number,
    extra: Partial<Parameters<typeof createHeavyGate>[0]> = {}
  ): { gate: ReturnType<typeof createHeavyGate>; tick: (ms: number) => void; logs: string[] } => {
    let t = 0
    let timers: { at: number; fn: () => void }[] = []
    const logs: string[] = []
    const gate = createHeavyGate({
      slots: () => slots,
      now: () => t,
      setTimer: (fn, ms) => {
        const x = { at: t + ms, fn }
        timers.push(x)
        return x
      },
      clearTimer: (x) => (timers = timers.filter((y) => y !== x)),
      log: (c, w) => logs.push(`${c} ${w}`),
      ...extra
    })
    const tick = (ms: number): void => {
      const end = t + ms
      for (;;) {
        const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        t = due.at
        timers = timers.filter((x) => x !== due)
        due.fn()
      }
      t = end
    }
    return { gate, tick, logs }
  }

  it('while busy a job waits up to 10 minutes, not 2, before it runs anyway', async () => {
    const { gate, tick, logs } = gateWith(1, { busy: () => true })
    await gate.acquire(kjob('a', 'test'))
    let b = ''
    void gate.acquire(kjob('b', 'test')).then((v) => (b = v))
    tick(3 * 60_000)
    await Promise.resolve()
    expect(b).toBe('')
    tick(7 * 60_000)
    await Promise.resolve()
    expect(b).toBe('timeout')
    expect(logs.at(-1)).toMatch(/^b test ran anyway after 600 s/)
  })

  it('while the Mac is overloaded (2 x cores) a job waits 30 minutes, not 10, before it runs anyway', async () => {
    const { gate, tick } = gateWith(1, { busy: () => true, overloaded: () => true })
    await gate.acquire(kjob('a', 'test'))
    let b = ''
    void gate.acquire(kjob('b', 'test')).then((v) => (b = v))
    tick(11 * 60_000)
    await Promise.resolve()
    expect(b).toBe('')
    tick(20 * 60_000)
    await Promise.resolve()
    expect(b).not.toBe('') // after 30 minutes (or when a's hold ended): never stuck for ever
  })

  it('heavy work under an agent without a slot takes a slot (a render, a script-run Xcode build)', async () => {
    const seen: { chatId: string; kind: 'e2e' | 'xcode' }[] = [{ chatId: 'render', kind: 'e2e' }]
    const { gate } = gateWith(2, { untracked: () => seen })
    expect(await gate.acquire(kjob('a', 'test'))).toBe('granted')
    let b = ''
    void gate.acquire(kjob('b', 'build')).then((v) => (b = v))
    await Promise.resolve()
    expect(b).toBe('') // 1 gated + 1 seen in ps = 2 slots
    // The script's Xcode build also fills the Xcode cap.
    seen.push({ chatId: 'ios', kind: 'xcode' })
    let x = ''
    void gate.acquire({ ...kjob('x', 'xcode'), toolUseId: 'tu-x' }).then((v) => (x = v))
    await Promise.resolve()
    expect(x).toBe('')
    seen.length = 0
    gate.recheck()
    await Promise.resolve()
    expect(b).toBe('granted')
  })

  it("an agent's own gated job covers what runs under it (not counted twice)", async () => {
    const { gate } = gateWith(2, { untracked: () => [{ chatId: 'a', kind: 'test' }] })
    expect(await gate.acquire(kjob('a', 'test'))).toBe('granted')
    expect(await gate.acquire(kjob('b', 'test'))).toBe('granted')
  })

  it('between idle and busy, starts are paced so a burst cannot outrun the load average', async () => {
    const { gate, tick } = gateWith(Infinity, { warm: () => true })
    expect(await gate.acquire(kjob('a', 'test'))).toBe('granted')
    let b = ''
    void gate.acquire(kjob('b', 'build')).then((v) => (b = v))
    await Promise.resolve()
    expect(b).toBe('')
    // A typecheck never waits for the pacing.
    expect(await gate.acquire(kjob('tc', 'typecheck'))).toBe('granted')
    tick(10_000)
    await Promise.resolve()
    expect(b).toBe('granted')
  })

  it('a second Xcode build waits the long wait on a Mac that is not idle, not 2 minutes', async () => {
    const { gate, tick } = gateWith(Infinity, { busy: () => false, idle: () => false })
    await gate.acquire(kjob('x1', 'xcode'))
    let x2 = ''
    void gate.acquire({ ...kjob('x2', 'xcode'), toolUseId: 'tu-x2' }).then((v) => (x2 = v))
    tick(5 * 60_000)
    await Promise.resolve()
    expect(x2).toBe('')
    tick(5 * 60_000)
    await Promise.resolve()
    expect(x2).toBe('timeout')
  })

  it('a background build that ended gives its slot back, not only at the end of the turn', async () => {
    const { gate } = gateWith(Infinity, { idle: () => false })
    await gate.acquire({ ...kjob('a', 'xcode'), toolUseId: 'bg', background: true })
    let b = ''
    void gate.acquire({ ...kjob('b', 'xcode'), toolUseId: 'fg' }).then((v) => (b = v))
    gate.releaseTool('bg') // "Command running in background with ID …"
    await Promise.resolve()
    expect(b).toBe('')
    // One still in the queue is not dropped by it.
    gate.taskEnded('fg')
    expect(gate.waiting().map((j) => j.chatId)).toEqual(['b'])
    gate.taskEnded('bg')
    await Promise.resolve()
    expect(b).toBe('granted')
  })
})
