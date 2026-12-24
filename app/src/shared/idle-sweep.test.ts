import { describe, expect, it } from 'vitest'
import { QuietClock, decideIdleStops, isEmulator, stoppedLine, underPressure } from './idle-sweep'
import { localPorts, parseProcRows, type ProcRow } from './agent-processes'

const S = 'Mon Dec  7 09:00:00 2026'
const SDK = '/Users/me/Library/Android/sdk/emulator'
const row = (pid: number, ppid: number, args: string, o: Partial<ProcRow> = {}): ProcRow => ({
  pid, ppid, start: S, cpu: 0, rssKb: 102400, cpuSec: 100, ageSec: 3600, args, ...o
})
const qemu = (avd: string): string =>
  `${SDK}/qemu/darwin-aarch64/qemu-system-aarch64-headless -netdelay none -netspeed full -avd ${avd} -nand-limits 1`
const launcher = (avd: string): string => `${SDK}/emulator -avd ${avd} -no-window`
const GB = 1024 * 1024

/** The Mac of the report: three idle emulators (5-6 GB), idle python servers in worktrees, the person's own. */
const mac = (): ProcRow[] => [
  row(2, 1, '/Applications/Superagent.app/Contents/MacOS/Superagent'),
  row(10, 2, 'zsh'),
  row(100, 1, launcher('Pixel_8'), { rssKb: 80_000 }),
  row(101, 100, qemu('Pixel_8'), { rssKb: 6 * GB, ageSec: 90_000 }),
  row(110, 1, launcher('Pixel_Tab'), { rssKb: 80_000 }),
  row(111, 110, qemu('Pixel_Tab'), { rssKb: 5 * GB }),
  row(120, 1, qemu('Pixel_Fold'), { rssKb: 5.5 * GB, cpu: 41 }), // in use right now
  row(200, 1, 'python3 -m http.server 8000', { rssKb: 40_000 }), // agent worktree
  row(201, 1, 'node /Users/me/HOBBY/wepush/.worktrees/wt-a1/app/server.js', { rssKb: 90_000 }),
  row(202, 1, 'python3 -m http.server 8001', { rssKb: 40_000 }), // the person's own project folder
  row(203, 1, 'python3 -m http.server 8002', { rssKb: 40_000 }), // worktree where an agent is working
  row(300, 1, '/Applications/Android Studio.app/Contents/MacOS/studio'),
  row(301, 300, qemu('Pixel_Mine'), { rssKb: 4 * GB }), // the person's own emulator
  row(400, 2, 'node /Users/me/HOBBY/wepush/.worktrees/wt-a1/app/vite.js', { rssKb: 90_000 }) // under Superagent
]
const cwds: Record<number, string> = {
  200: '/Users/me/HOBBY/wepush/.worktrees/wt-old',
  201: '/Users/me/HOBBY/wepush/.worktrees/wt-a1/app',
  202: '/Users/me/HOBBY/wepush',
  203: '/Users/me/HOBBY/wepush/.worktrees/wt-busy',
  400: '/Users/me/HOBBY/wepush/.worktrees/wt-a1/app'
}
const listeners = new Map<number, number[]>([[200, [8000]], [201, [3000]], [202, [8001]], [203, [8002]], [400, [5173]]])

function run(o: { minutes: number; pressure?: boolean; rows?: ProcRow[]; owned?: number[]; busy?: string[] }) {
  const rows = o.rows ?? mac()
  const clock = new QuietClock()
  // One sample a minute, the way the sweep runs: CPU time barely moves.
  for (let m = 0; m <= o.minutes; m++) clock.update(rows, m * 60_000)
  return decideIdleStops({
    rows, now: o.minutes * 60_000, clock,
    ownerOf: (p) => (o.owned?.includes(p.pid) ? 'chat-1' : null),
    ours: new Set([2, 10, 400]),
    listeners,
    cwdOf: (pid) => cwds[pid] ?? null,
    busyFolders: o.busy ?? ['/Users/me/HOBBY/wepush/.worktrees/wt-busy'],
    pressure: o.pressure ?? false,
    selfPid: 2
  })
}
const pids = (s: { pid: number }[]): number[] => s.map((x) => x.pid).sort((a, b) => a - b)

describe('isEmulator', () => {
  it('knows the QEMU process and the launcher, nothing else', () => {
    expect(isEmulator(qemu('Pixel_8'))).toBe(true)
    expect(isEmulator(launcher('Pixel_8'))).toBe(true)
    expect(isEmulator('/usr/bin/qemu-system-x86_64 -m 512 disk.img')).toBe(false)
    expect(isEmulator('node emulator.js')).toBe(false)
  })
})

describe('real ps output', () => {
  it('reads a real emulator row (orphaned, 1.6 GB, no launcher left)', () => {
    const [r] = parseProcRows(
      '95560     1 Wed Dec  9 16:02:45 2026      11.7 1609504  13:40.18       28:48 /Users/me/Library/Android/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64-headless -avd wepush_pixel8 -port 5570 -no-snapshot-save -no-audio'
    )
    expect(isEmulator(r.args)).toBe(true)
    expect(r.rssKb).toBe(1609504)
  })
})

describe('idle sweep decision', () => {
  it('stops idle emulators and idle worktree servers after 30 quiet minutes, nothing else', () => {
    const s = run({ minutes: 31 })
    expect(pids(s)).toEqual([100, 101, 110, 111, 200, 201])
  })
  it('waits until 30 minutes', () => {
    expect(run({ minutes: 29 })).toEqual([])
  })
  it('a near-idle emulator (1-2% CPU) still counts as idle, a busy one does not', () => {
    let t = 0
    const rows = mac()
    const clock = new QuietClock()
    for (let m = 0; m <= 31; m++) {
      t = m * 60_000
      // 101 uses 1 s of CPU a minute (~1.7%); 111 uses 20 s a minute (33%) for the last 5 minutes only.
      clock.update(rows.map((r) => (r.pid === 101 ? { ...r, cpuSec: 100 + m } : r.pid === 111 ? { ...r, cpuSec: 100 + (m > 26 ? 20 * (m - 26) : 0) } : r)), t)
    }
    const s = decideIdleStops({
      rows, now: t, clock, ownerOf: () => null, ours: new Set([2, 10, 400]), listeners,
      cwdOf: (pid) => cwds[pid] ?? null, busyFolders: [], pressure: false, selfPid: 2
    })
    expect(pids(s)).toContain(101)
    expect(pids(s)).not.toContain(111)
  })
  it('never touches CPU in use right now, the person\'s own emulator, own project folder, or a worktree an agent works in', () => {
    const s = pids(run({ minutes: 60 }))
    expect(s).not.toContain(120) // 41% CPU
    expect(s).not.toContain(301) // under Android Studio
    expect(s).not.toContain(202) // outside .worktrees
    expect(s).not.toContain(203) // a live agent works there
    expect(s).not.toContain(400) // Superagent's own tree
    expect(s).not.toContain(2)
    expect(s).not.toContain(300)
  })
  it('leaves what an agent holds a record of to the reclaimer', () => {
    expect(pids(run({ minutes: 31, owned: [101, 100, 200] }))).toEqual([110, 111, 201])
  })
  it('a worktree with an agent below or above the server folder counts as busy', () => {
    expect(pids(run({ minutes: 31, busy: ['/Users/me/HOBBY/wepush/.worktrees/wt-a1'] }))).not.toContain(201)
  })
  it('under memory pressure emulators go after 10 minutes, the biggest first and alone; servers still wait 30', () => {
    const s = run({ minutes: 11, pressure: true })
    expect(pids(s)).toEqual([100, 101]) // 6 GB Pixel_8 and its launcher; Pixel_Tab waits for the next sweep
    expect(run({ minutes: 11, pressure: false })).toEqual([])
    const later = run({ minutes: 31, pressure: true })
    expect(pids(later)).toEqual([100, 101, 200, 201])
  })
  it('an emulator that was busy 5 minutes ago stays even under pressure', () => {
    const rows = mac()
    const clock = new QuietClock()
    for (let m = 0; m <= 12; m++)
      clock.update(rows.map((r) => (r.pid === 101 ? { ...r, cpuSec: 100 + (m >= 7 ? 30 * (m - 6) : 0) } : r)), m * 60_000)
    const s = decideIdleStops({
      rows, now: 12 * 60_000, clock, ownerOf: () => null, ours: new Set([2]), listeners,
      cwdOf: () => null, busyFolders: [], pressure: true, selfPid: 2
    })
    expect(pids(s)).toEqual([110, 111])
  })
  it('a process first seen now has not been quiet yet', () => {
    expect(run({ minutes: 0 })).toEqual([])
  })
})

describe('pressure and the log line', () => {
  it('pressure is the kernel level or a low available figure', () => {
    expect(underPressure({ availableMb: 9000, pressure: 'normal' })).toBe(false)
    expect(underPressure({ availableMb: 9000, pressure: 'warn' })).toBe(true)
    expect(underPressure({ availableMb: 1500, pressure: 'normal' })).toBe(true)
    expect(underPressure(null)).toBe(false)
  })
  it('says what went and how much it freed, one line', () => {
    const s = run({ minutes: 31 })
    expect(stoppedLine(s)).toBe('Stopped 2 idle Android emulators and 2 idle dev servers from agent folders, freed 11.3 GB.')
    expect(stoppedLine([])).toBeNull()
  })
})

describe('a dev server somebody has a page of', () => {
  const WT = '/Users/me/p/.worktrees/wt-1'
  const server = (): ProcRow => ({ pid: 50, ppid: 1, start: 'S', cpu: 0, rssKb: 900_000, cpuSec: 9, ageSec: 9999, args: 'node /x/node_modules/.bin/vite' })
  const due = (o: Partial<Parameters<typeof decideIdleStops>[0]>, minutes = 31): number[] => {
    const clock = new QuietClock()
    for (let m = 0; m <= minutes; m++) clock.update([server()], m * 60_000)
    return pids(decideIdleStops({
      rows: [server()], now: minutes * 60_000, clock, ownerOf: () => null, ours: new Set(), listeners: new Map([[50, [5173]]]),
      cwdOf: () => WT, busyFolders: [], pressure: false, selfPid: 2, connections: [], ...o
    }))
  }
  it('stays while a page is connected, open in Superagent’s browser, or nobody could say', () => {
    expect(due({})).toEqual([50])
    expect(due({ connections: [{ pid: 50, local: '127.0.0.1:5173', remote: '127.0.0.1:61000' }] })).toEqual([])
    expect(due({ openPorts: new Set([5173]) })).toEqual([])
    expect(due({ connections: null })).toEqual([])
  })
  it('its own calls out, and pages of another server, do not count', () => {
    expect(due({ connections: [{ pid: 50, local: '127.0.0.1:61000', remote: '127.0.0.1:5432' }], openPorts: new Set([3000]) })).toEqual([50])
  })
  it('reads local pages out of addresses', () => {
    expect([...localPorts(['http://localhost:5173/a', 'http://127.0.0.1:3000', 'http://app.localhost:81/', 'https://example.com:444/', 'file:///x', ''])]).toEqual([5173, 3000, 81])
  })
})
