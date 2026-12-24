import { describe, expect, it } from 'vitest'
import { createReclaimer } from './agent-reclaim-core'
import type { Proc } from '../shared/agent-leftovers'

const S = 'Mon Nov 30 09:00:00 2026'
const p = (pid: number, ppid: number, args: string): Proc => ({ pid, ppid, pgid: pid, start: S, cpu: 0, args })

/** A world with two agents (A: backend 100, B: backend 200) and the user's own dev server. */
function world() {
  let table: Proc[] = [
    p(1, 0, '/sbin/launchd'),
    p(10, 1, '/Applications/SuperAgent.app/Contents/MacOS/SuperAgent'),
    p(100, 10, 'claude --print'),
    p(104, 100, 'node mcp-server.js --stdio'),
    p(200, 10, 'claude --print'),
    p(900, 1, 'node /Users/me/app/node_modules/.bin/vite --port 3000')
  ]
  const killed: number[] = []
  const state = {
    running: new Set(['A', 'B']),
    generating: new Set<string>(),
    done: new Set<string>(),
    closed: new Set<string>(),
    waiting: new Map<string, number>(),
    sims: new Map<string, number>([['A', 1]]),
    t: 1_000_000,
    stubborn: new Set<number>()
  }
  const roots: Record<string, number[]> = { A: [100], B: [200] }
  const r = createReclaimer({
    ps: async () => table,
    kill: (pid, sig) => {
      killed.push(pid)
      if (sig === 'SIGKILL' || !state.stubborn.has(pid)) table = table.filter((x) => x.pid !== pid)
    },
    sleep: async () => undefined,
    selfPid: 10,
    rootsOf: (c) => (state.running.has(c) ? roots[c] ?? [] : []),
    runningChats: () => [...state.running],
    ownsSims: (c) => (state.sims.get(c) ?? 0) > 0,
    shutSims: async (c) => {
      const n = state.sims.get(c) ?? 0
      state.sims.set(c, 0)
      return n
    },
    closed: (c) => state.closed.has(c),
    done: (c) => state.done.has(c),
    generating: (c) => state.generating.has(c),
    waitingOn: (c) => state.waiting.get(c) ?? 0,
    now: () => state.t
  })
  return {
    r,
    state,
    killed,
    add: (...x: Proc[]) => void (table = [...table, ...x]),
    pids: () => table.map((x) => x.pid)
  }
}

async function startWork(w: ReturnType<typeof world>) {
  await w.r.sample() // first look: baseline (their tool servers)
  w.state.generating.add('A')
  w.add(p(101, 100, 'zsh -c npm run dev'), p(102, 101, 'node /w/a/node_modules/.bin/vite --port 5173'))
  w.add(p(201, 200, 'node server.js')) // B's
  await w.r.sample()
}

describe('reclaim: ownership', () => {
  it('frees A’s processes and simulator, and never B’s, the user’s, Superagent’s or A’s own tool server', async () => {
    const w = world()
    await startWork(w)
    w.state.generating.delete('A')
    w.state.done.add('A')
    const f = await w.r.reclaim('A', 'done')
    expect(f).toEqual({ sims: 1, procs: 2 })
    expect(w.killed.sort()).toEqual([101, 102])
    expect(w.pids()).toEqual(expect.arrayContaining([1, 10, 100, 104, 200, 201, 900]))
    expect(w.r.freedOf('A')).toEqual({ sims: 1, procs: 2 })
    expect(w.r.freedOf('B')).toBeNull()
  })

  it('a process that ignores SIGTERM is killed outright', async () => {
    const w = world()
    await startWork(w)
    w.state.stubborn.add(102)
    const f = await w.r.reclaim('A', 'done')
    expect(f.procs).toBe(2)
    expect(w.pids()).not.toContain(102)
  })

  it('an agent that recorded nothing frees nothing', async () => {
    const w = world()
    await w.r.sample()
    expect(await w.r.reclaim('B', 'done')).toEqual({ sims: 0, procs: 0 })
    expect(w.killed).toEqual([])
  })

  it('what is already running when the agent is first seen is not its leftover', async () => {
    const w = world()
    w.add(p(105, 100, 'node some-helper.js'))
    await w.r.sample()
    expect(await w.r.reclaim('A', 'done')).toEqual({ sims: 1, procs: 0 })
    expect(w.pids()).toContain(105)
  })

  it('the user’s dev server is never touched, even when the agent was never recorded', async () => {
    const w = world()
    await startWork(w)
    await w.r.reclaim('A', 'closed')
    await w.r.reclaim('B', 'closed')
    expect(w.pids()).toContain(900)
  })
})

describe('reclaim: triggers', () => {
  it('nothing while the agent works', async () => {
    const w = world()
    await startWork(w)
    expect(await w.r.tick()).toEqual([])
    expect(w.killed).toEqual([])
  })

  it('Done frees at the next look', async () => {
    const w = world()
    await startWork(w)
    w.state.generating.delete('A')
    w.state.done.add('A')
    const out = await w.r.tick()
    expect(out.map((o) => [o.chatId, o.reason])).toEqual([['A', 'done']])
  })

  it('idle for 5 minutes frees; 4 minutes does not', async () => {
    const w = world()
    await startWork(w)
    w.state.generating.delete('A')
    w.r.noteTurnEnd('A')
    w.state.t += 4 * 60_000
    expect(await w.r.tick()).toEqual([])
    w.state.t += 61_000
    const out = await w.r.tick()
    expect(out[0]).toMatchObject({ chatId: 'A', reason: 'idle' })
  })

  it('a Monitor / background task it waits on keeps everything', async () => {
    const w = world()
    await startWork(w)
    w.state.generating.delete('A')
    w.state.done.add('A')
    w.state.waiting.set('A', 1)
    expect(await w.r.tick()).toEqual([])
    expect(w.killed).toEqual([])
    w.state.waiting.set('A', 0)
    expect((await w.r.tick()).length).toBe(1)
  })

  it('closing frees at once, even mid-turn', async () => {
    const w = world()
    await startWork(w)
    w.state.closed.add('A')
    const out = await w.r.tick()
    expect(out[0]).toMatchObject({ chatId: 'A', reason: 'closed' })
  })

  it('a killed turn (the agent process gone) frees what it left', async () => {
    const w = world()
    await startWork(w)
    w.state.generating.delete('A')
    w.state.running.delete('A')
    const out = await w.r.tick()
    expect(out[0]).toMatchObject({ chatId: 'A', reason: 'exited', freed: { sims: 1, procs: 2 } })
  })

  it('frees once; a new turn that starts more is freed again later', async () => {
    const w = world()
    await startWork(w)
    w.state.generating.delete('A')
    w.state.done.add('A')
    await w.r.tick()
    expect(await w.r.tick()).toEqual([])
    w.r.noteStarted('A')
    w.state.generating.add('A')
    w.add(p(110, 100, 'node dev-server.js --port 4000'))
    await w.r.sample()
    w.state.generating.delete('A')
    const out = await w.r.tick()
    expect(out[0].freed.procs).toBe(1)
    expect(w.r.freedOf('A')).toEqual({ sims: 1, procs: 3 })
    expect(w.r.totals()).toEqual({ sims: 1, procs: 3 })
  })

  it('held() lists what a finished agent still holds', async () => {
    const w = world()
    await startWork(w)
    expect(w.r.held().map((h) => [h.chatId, h.procs])).toEqual([['A', 2], ['B', 1]])
    await w.r.reclaim('A', 'done')
    expect(w.r.held().map((h) => h.chatId)).toEqual(['B'])
  })
})

describe('stopPids: the Conductor asks to stop processes', () => {
  it('stops a listed process of the agent and its children, never another agent’s or its plumbing', async () => {
    const w = world()
    await startWork(w)
    const stopped: number[] = []
    const gone = await w.r.stopPids('A', [101, 201, 104, 100, 10, 900], 'asked')
    stopped.push(...gone.map((p) => p.pid))
    expect(stopped.sort()).toEqual([101, 102])
    expect(w.pids()).toEqual(expect.arrayContaining([1, 10, 100, 104, 200, 201, 900]))
  })
  it('a pid that is not in its ledger stops nothing', async () => {
    const w = world()
    await startWork(w)
    expect(await w.r.stopPids('B', [101], 'asked')).toEqual([])
    expect(w.killed).toEqual([])
  })
})

describe('reclaim: test apps go when the turn ends', () => {
  const electron = '/w/a/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --remote-debugging-port=0'
  const tsc = 'node /w/a/node_modules/.bin/tsc --noEmit'

  async function turnEnds(w: ReturnType<typeof world>) {
    await w.r.sample()
    w.state.generating.add('A')
    w.add(p(110, 100, 'zsh -c npx playwright test'), p(111, 110, electron), p(112, 111, 'Electron Helper (Renderer)'))
    w.add(p(113, 100, tsc))
    await w.r.sample()
    w.state.generating.delete('A')
    w.r.noteTurnEnd('A')
  }

  it('stops its Electron app and playwright run at once, keeps the rest for the idle rule, and spares B', async () => {
    const w = world()
    await turnEnds(w)
    w.add(p(210, 200, electron))
    await w.r.reclaimTestApps('A')
    expect(w.pids()).not.toContain(111)
    expect(w.pids()).not.toContain(112)
    expect(w.pids()).toContain(113) // not a test app: the idle rule decides
    expect(w.pids()).toContain(210) // another agent's
    expect(w.pids()).toContain(104) // its own tool server
  })

  it('never while its turn runs or while it waits on a background task', async () => {
    const w = world()
    await turnEnds(w)
    w.state.waiting.set('A', 1)
    await w.r.reclaimTestApps('A')
    expect(w.pids()).toContain(111)
    w.state.waiting.delete('A')
    w.state.generating.add('A')
    await w.r.reclaimTestApps('A')
    expect(w.pids()).toContain(111)
  })

  it('leaves its simulator alone (the hand-over rules own it)', async () => {
    const w = world()
    await turnEnds(w)
    await w.r.reclaimTestApps('A')
    expect(w.state.sims.get('A')).toBe(1)
  })
})

describe('a Firestore-style emulator gets its 30 quiet minutes (idle-sweep.ts), not the end of the turn', () => {
  const FB = 'node /w/a/node_modules/.bin/firebase emulators:start --only firestore'
  const JAVA = 'java -jar /x/cloud-firestore-emulator-v1.22.0.jar --port 8591'
  async function withEmulator(): Promise<ReturnType<typeof world>> {
    const w = world()
    await startWork(w)
    // Started by a script of A's, beside its Vite.
    w.add(p(110, 100, 'npm run dev:all'), p(111, 110, FB), p(112, 111, JAVA))
    await w.r.sample()
    w.state.generating.delete('A')
    w.r.noteTurnEnd('A')
    return w
  }
  const left = (w: ReturnType<typeof world>): number[] => w.pids().filter((x) => x >= 101 && x <= 112 && x !== 104)
  it('the turn end takes the dev server only', async () => {
    const w = await withEmulator()
    await w.r.reclaimTestApps('A')
    expect(w.pids()).not.toContain(102)
    expect(left(w)).toEqual(expect.arrayContaining([110, 111, 112]))
  })
  it('nor does 5 minutes idle, Done, or its process ending; closing does', async () => {
    const w = await withEmulator()
    w.state.t += 6 * 60_000
    await w.r.tick()
    expect(left(w)).toEqual([110, 111, 112])
    w.state.done.add('A')
    w.r.noteTurnEnd('A')
    await w.r.tick()
    w.state.running.delete('A')
    w.r.noteTurnEnd('A')
    await w.r.tick()
    expect(left(w)).toEqual([110, 111, 112])
    w.state.closed.add('A')
    w.r.noteTurnEnd('A')
    await w.r.tick()
    expect(left(w)).toEqual([])
  })
})
