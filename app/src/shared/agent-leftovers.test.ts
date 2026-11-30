import { describe, expect, it } from 'vitest'
import {
  Ledger,
  RECLAIM_IDLE_MS,
  classify,
  descendants,
  dueReason,
  freedLine,
  leakLines,
  parseProcs,
  procKey,
  protectedPids,
  recordUnder,
  reclaimTargets,
  simulatorsBootedBy,
  type Proc
} from './agent-leftovers'

const S = 'Mon Nov 30 09:00:00 2026'
const p = (pid: number, ppid: number, args: string, start = S): Proc => ({
  pid,
  ppid,
  pgid: pid,
  start,
  cpu: 0,
  args
})

// 1 launchd > 10 Superagent > 100 claude (agent A) > 101 zsh > 102 vite dev server > 103 esbuild
//                           > 200 claude (agent B) > 201 zsh > 202 node server (B's)
//             > 900 the user's own dev server (Terminal)
const table = [
  p(1, 0, '/sbin/launchd'),
  p(10, 1, '/Applications/SuperAgent.app/Contents/MacOS/SuperAgent'),
  p(100, 10, '/usr/local/bin/claude --print'),
  p(101, 100, 'zsh -c npm run dev'),
  p(102, 101, 'node /w/a/node_modules/.bin/vite'),
  p(103, 102, 'esbuild --service'),
  p(104, 100, 'node /x/mcp-server.js --stdio'),
  p(200, 10, '/usr/local/bin/claude --print'),
  p(201, 200, 'zsh -c node server.js'),
  p(202, 201, 'node server.js'),
  p(900, 1, 'node /Users/me/my-app/node_modules/.bin/vite'),
  p(901, 1, 'Google Chrome')
]

describe('parsing', () => {
  it('reads ps rows with a start time', () => {
    const rows = parseProcs(
      '  102   101   101 Mon Nov 30 09:00:00 2026  12.5 node /w/a/node_modules/.bin/vite --port 5173\n garbage\n'
    )
    expect(rows).toEqual([
      { pid: 102, ppid: 101, pgid: 101, start: S, cpu: 12.5, args: 'node /w/a/node_modules/.bin/vite --port 5173' }
    ])
  })
  it('finds every descendant, not the root', () => {
    expect(descendants(table, 100).map((x) => x.pid).sort()).toEqual([101, 102, 103, 104])
  })
  it('classifies what agents leave', () => {
    expect(classify('node vite --port 5173')).toBe('server')
    expect(classify('/x/Electron.app/Contents/MacOS/Electron .')).toBe('electron')
    expect(classify('chrome-headless-shell --remote-debugging-pipe')).toBe('playwright')
    expect(classify('xcodebuild -scheme App test')).toBe('build')
    expect(classify('tsc --watch')).toBe('watcher')
  })
})

describe('ownership: never kill what is not the agent’s', () => {
  const live = table
  const ledger = new Ledger()
  recordUnder(ledger, 'A', 100, live, new Set())
  recordUnder(ledger, 'B', 200, live, new Set())

  it('records only what ran under each agent, not its own tool servers', () => {
    expect(ledger.of('A').map((x) => x.pid).sort()).toEqual([101, 102, 103])
    expect(ledger.of('B').map((x) => x.pid).sort()).toEqual([201, 202])
  })

  it('kills A’s tree and nothing of B’s, the user’s, Superagent’s or the agent itself', () => {
    const pids = reclaimTargets({ chatId: 'A', ledger, live, selfPid: 10 }).map((x) => x.pid)
    expect(pids.sort()).toEqual([101, 102, 103])
    for (const never of [1, 10, 100, 104, 200, 201, 202, 900, 901]) expect(pids).not.toContain(never)
  })

  it('kills children before their parents', () => {
    const pids = reclaimTargets({ chatId: 'A', ledger, live, selfPid: 10 }).map((x) => x.pid)
    expect(pids.indexOf(103)).toBeLessThan(pids.indexOf(102))
    expect(pids.indexOf(102)).toBeLessThan(pids.indexOf(101))
  })

  it('survivors reparented to launchd are still the agent’s (seen under it before)', () => {
    const orphaned = table.map((x) => (x.pid === 100 || x.pid === 101 ? x : x.pid === 102 ? { ...x, ppid: 1 } : x))
    const gone = orphaned.filter((x) => x.pid !== 100 && x.pid !== 101)
    const pids = reclaimTargets({ chatId: 'A', ledger, live: gone, selfPid: 10 }).map((x) => x.pid)
    expect(pids.sort()).toEqual([102, 103])
  })

  it('a reused pid (different start time) is not the agent’s', () => {
    // 101 and 102 are gone; a stranger now has pid 102 (started later, under launchd)
    const reused = live
      .filter((x) => x.pid !== 101 && x.pid !== 103)
      .map((x) => (x.pid === 102 ? { ...x, ppid: 1, start: 'Mon Nov 30 11:11:11 2026', args: 'node my-other-thing' } : x))
    const pids = reclaimTargets({ chatId: 'A', ledger, live: reused, selfPid: 10 }).map((x) => x.pid)
    expect(pids).toEqual([])
  })

  it('a process another agent owns is never taken, even under A', () => {
    const l = new Ledger()
    l.claim('B', [p(102, 101, 'node /w/a/node_modules/.bin/vite')])
    recordUnder(l, 'A', 100, live, new Set())
    const pids = reclaimTargets({ chatId: 'A', ledger: l, live, selfPid: 10 }).map((x) => x.pid)
    expect(pids).not.toContain(102)
    expect(pids).toContain(101)
  })

  it('what the agent started before it began (baseline) is not recorded', () => {
    const l = new Ledger()
    recordUnder(l, 'A', 100, live, new Set([procKey(live[3])])) // 101 was there already
    expect(l.of('A').map((x) => x.pid)).not.toContain(101)
  })

  it('never kills Superagent or its ancestors, even if recorded by mistake', () => {
    const l = new Ledger()
    l.claim('A', [live[1], live[0]])
    expect(reclaimTargets({ chatId: 'A', ledger: l, live, selfPid: 10 })).toEqual([])
    expect([...protectedPids(live, 10)].sort((a, b) => a - b)).toEqual([0, 1, 10])
  })

  it('keeps what the agent still waits on', () => {
    const pids = reclaimTargets({ chatId: 'A', ledger, live, selfPid: 10, keep: new Set([102]) }).map((x) => x.pid)
    expect(pids).not.toContain(102)
  })

  it('an agent with nothing recorded kills nothing', () => {
    expect(reclaimTargets({ chatId: 'C', ledger, live, selfPid: 10 })).toEqual([])
  })

  it('forget and prune drop the ledger', () => {
    const l = new Ledger()
    recordUnder(l, 'A', 100, live, new Set())
    l.prune('A', live.filter((x) => x.pid !== 103))
    expect(l.of('A').map((x) => x.pid).sort()).toEqual([101, 102])
    l.forget('A')
    expect(l.of('A')).toEqual([])
    expect(l.ownerOf(live[3])).toBeNull()
  })
})

describe('triggers', () => {
  const base = { closed: false, generating: false, exited: false, done: false, waitingOn: 0, idleSince: null, now: 10_000_000 }
  it('closed always goes, even mid-turn or waiting', () => {
    expect(dueReason({ ...base, closed: true, generating: true, waitingOn: 2 })).toBe('closed')
  })
  it('nothing while its turn runs', () => {
    expect(dueReason({ ...base, generating: true, exited: true, done: true })).toBeNull()
  })
  it('nothing while it waits on a Monitor, background task, approval or slot', () => {
    expect(dueReason({ ...base, done: true, waitingOn: 1 })).toBeNull()
    expect(dueReason({ ...base, idleSince: 0, waitingOn: 1 })).toBeNull()
  })
  it('exited (turn killed) goes', () => {
    expect(dueReason({ ...base, exited: true })).toBe('exited')
  })
  it('Done goes', () => {
    expect(dueReason({ ...base, done: true })).toBe('done')
  })
  it('idle goes after five minutes, not before', () => {
    const now = 10_000_000
    expect(dueReason({ ...base, idleSince: now - RECLAIM_IDLE_MS + 1 })).toBeNull()
    expect(dueReason({ ...base, idleSince: now - RECLAIM_IDLE_MS })).toBe('idle')
  })
  it('an agent with no end in sight is left alone', () => {
    expect(dueReason(base)).toBeNull()
  })
})

describe('simulators and words', () => {
  it('finds the UDIDs a command boots', () => {
    const u = '0A1B2C3D-0000-4000-8000-ABCDEF012345'
    expect(simulatorsBootedBy(`xcrun simctl boot ${u.toLowerCase()} && xcrun simctl bootstatus ${u} -b`)).toEqual([u])
    expect(simulatorsBootedBy('xcrun simctl boot booted')).toEqual([])
    expect(simulatorsBootedBy('xcrun simctl list')).toEqual([])
  })
  it('the card line', () => {
    expect(freedLine({ sims: 1, procs: 3 })).toBe('Freed: 1 simulator, 3 processes')
    expect(freedLine({ sims: 0, procs: 1 })).toBe('Freed: 1 process')
    expect(freedLine({ sims: 2, procs: 0 })).toBe('Freed: 2 simulators')
    expect(freedLine({ sims: 0, procs: 0 })).toBeNull()
    expect(freedLine(null)).toBeNull()
  })
  it('the state block lists leaks, none when clean', () => {
    expect(leakLines([{ who: '#103', sims: 0, procs: 0, kinds: [] }])).toEqual([])
    const [l] = leakLines([{ who: '#103', sims: 1, procs: 2, kinds: ['server', 'other', 'server'] }])
    expect(l).toContain('#103 1 simulator + 2 processes (server)')
  })
})
