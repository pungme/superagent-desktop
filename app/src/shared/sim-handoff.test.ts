import { describe, expect, it } from 'vitest'
import {
  canTakeOver,
  handOff,
  holdLines,
  holderKind,
  waitingLine,
  type HandoffDeps,
  type Holder,
  type HolderKind
} from './sim-handoff'

const facts = { generating: false, named: false, gone: false, done: false }

describe('holderKind', () => {
  it('a working agent and a running test are busy; everything else is free to hand over', () => {
    expect(holderKind({ ...facts, generating: true })).toBe('working')
    expect(holderKind({ ...facts, named: true })).toBe('testing')
    expect(holderKind({ ...facts })).toBe('idle')
    expect(holderKind({ ...facts, done: true })).toBe('finished')
    expect(holderKind({ ...facts, gone: true, generating: true })).toBe('gone')
    expect(['working', 'testing'].map((k) => canTakeOver(k as HolderKind))).toEqual([false, false])
    expect(['idle', 'finished', 'gone'].map((k) => canTakeOver(k as HolderKind))).toEqual([true, true, true])
  })
  it('a test the agent left running keeps the device even when its turn ended and it is Done', () => {
    expect(holderKind({ generating: false, named: true, gone: false, done: true })).toBe('testing')
  })
})

/** A fake clock and a holder that changes as time passes. */
function world(kindAt: (ms: number) => HolderKind | null, timeoutMs = 60_000) {
  let t = 0
  const log: string[] = []
  const taken: Holder[] = []
  const deps: HandoffDeps = {
    holder: async () => {
      const k = kindAt(t)
      return k ? { chatId: 'c201', name: '#201 Wrapped 2026', kind: k } : null
    },
    takeOver: async (h) => {
      taken.push(h)
    },
    waiting: (line) => log.push(line),
    finished: () => log.push('done'),
    sleep: async (ms) => {
      t += ms
    },
    now: () => t,
    timeoutMs,
    pollMs: 2_000
  }
  return { deps, log, taken, at: () => t }
}

describe('handOff', () => {
  it('a finished holder hands the simulator over at once, without waiting', async () => {
    const w = world(() => 'finished')
    const r = await handOff('iPhone 17', w.deps)
    expect(r).toMatchObject({ took: true, waitedMs: 0 })
    expect(r.took && r.note).toBe('Took over the iPhone simulator from #201 Wrapped 2026 (finished, running nothing).')
    expect(w.taken).toHaveLength(1)
    expect(w.log).toEqual(['done']) // never entered the queue
  })

  it('an idle holder (turn ended, nothing running) hands it over at once', async () => {
    const w = world(() => 'idle')
    const r = await handOff('iPhone 17', w.deps)
    expect(r.took).toBe(true)
    expect(w.taken[0].kind).toBe('idle')
    expect(w.log).toEqual(['done'])
  })

  it('a closed holder hands it over at once', async () => {
    const r = await handOff('iPhone 17', world(() => 'gone').deps)
    expect(r.took && r.note).toContain('its conversation is closed')
  })

  it('nobody holding it is not a handoff at all', async () => {
    const w = world(() => null)
    expect(await handOff('iPhone 17', w.deps)).toEqual({ took: true, note: '', waitedMs: 0 })
    expect(w.taken).toEqual([])
  })

  it('a busy holder is never taken from: the asker waits in a visible queue, then gives up with words', async () => {
    const w = world(() => 'working', 10_000)
    const r = await handOff('iPhone 17', w.deps)
    expect(w.taken).toEqual([])
    expect(r.took).toBe(false)
    expect(w.log[0]).toBe('waiting for the iPhone simulator, held by #201 Wrapped 2026 (working)')
    expect(w.log.at(-1)).toBe('done')
    const text = !r.took ? r.text : ''
    expect(text).toContain('#201 Wrapped 2026')
    expect(text).toContain('working')
    expect(text).not.toMatch(/occupied/i)
  })

  it('a holder running a test says so, and is not taken from either', async () => {
    const w = world(() => 'testing', 4_000)
    const r = await handOff('iPad Pro 11-inch (M5)', w.deps)
    expect(r.took).toBe(false)
    expect(w.log[0]).toBe('waiting for the iPad Pro simulator, held by #201 Wrapped 2026 (running a test)')
  })

  it('waits while the holder works, then takes it the moment its turn ends', async () => {
    const w = world((t) => (t < 6_000 ? 'working' : 'idle'))
    const r = await handOff('iPhone 17', w.deps)
    expect(r.took).toBe(true)
    expect(r.waitedMs).toBe(6_000)
    expect(w.log.filter((l) => l.startsWith('waiting'))).toHaveLength(3) // t = 0, 2 s, 4 s
    expect(w.taken).toHaveLength(1)
  })
})

describe('the words', () => {
  it('say who holds it and what it does, never just "occupied"', () => {
    expect(waitingLine('iPhone 17', '#201', 'idle')).toBe('waiting for the iPhone simulator, held by #201 (idle, freeing)')
    expect(waitingLine('iPhone Duo', '#109', 'finished')).toBe('waiting for the iPhone Duo simulator, held by #109 (finished, freeing)')
  })
  it("the Conductor's lines flag a finished or idle holder and who waits, and leave a busy one alone", () => {
    const lines = holdLines([
      { device: 'iPhone 17', holder: '#201 Wrapped', kind: 'finished', booted: true, waiting: ['#202 Wrapped check'] },
      { device: 'iPad Pro 11-inch (M5)', holder: '#109 Discovery', kind: 'working', booted: false, waiting: ['#202 Wrapped check'] },
      { device: 'iPhone Duo', holder: null, kind: null, booted: false, waiting: [] },
      { device: 'iPhone 17', holder: '#150 Old', kind: 'idle', booted: false, waiting: [] }
    ])
    expect(lines[0]).toContain('held by #201 Wrapped (finished, freeing)')
    expect(lines[0]).toContain('FREE TO TAKE')
    expect(lines[0]).toContain('conductor_free_simulator')
    expect(lines[1]).toBe('iPad Pro simulator: held by #109 Discovery (working) — in use; #202 Wrapped check waits for it')
    expect(lines[2]).toContain('held by #150 Old (idle, freeing)')
    expect(lines).toHaveLength(3) // the Duo nobody holds is not listed
  })
})
