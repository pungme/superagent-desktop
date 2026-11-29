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
    const { gate } = fake(2)
    const order: string[] = []
    const all = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) =>
      gate.acquire(job(id)).then((v) => order.push(`${id}:${v}`))
    )
    await Promise.resolve()
    expect(gate.running().map((j) => j.chatId)).toEqual(['a', 'b'])
    expect(gate.waiting().map((j) => j.chatId)).toEqual(['c', 'd', 'e', 'f'])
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
  it('"no limit" or a larger limit lets the waiting jobs go at once; hold back off keeps the limit on a busy Mac', async () => {
    const { governorNow } = await import('../shared/heavy-jobs')
    let settings: import('../shared/heavy-jobs').GovernorSettings = {
      holdBack: true,
      slots: 'auto'
    }
    const load = 238 // a busy 18-core Mac
    const gate = createHeavyGate({ slots: () => governorNow(settings, 18, load).slots })
    await gate.acquire(job('a'))
    let b = ''
    let c = ''
    void gate.acquire(job('b')).then((v) => (b = v))
    void gate.acquire(job('c')).then((v) => (c = v))
    await Promise.resolve()
    expect(gate.running().length).toBe(1) // busy and holding back: one at a time
    settings = { holdBack: false, slots: 'auto' }
    gate.recheck()
    await Promise.resolve()
    expect(b).toBe('granted') // the limit (2) again
    expect(c).toBe('')
    settings = { holdBack: false, slots: 'none' }
    gate.recheck()
    await Promise.resolve()
    expect(c).toBe('granted')
    expect(await gate.acquire(job('d'))).toBe('granted') // nothing queues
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
