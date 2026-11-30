import { describe, expect, it } from 'vitest'
import {
  IDLE_PROC_MS,
  devRuntime,
  folderLabel,
  personApproved,
  stopChoices,
  IdleClock,
  clockSec,
  listProcesses,
  parseListeners,
  parseProcRows,
  processLine,
  stoppable,
  stoppedNote,
  type ProcRow
} from './agent-processes'

const S = 'Mon Nov 30 09:00:00 2026'
const row = (pid: number, ppid: number, args: string, o: Partial<ProcRow> = {}): ProcRow => ({
  pid, ppid, start: S, cpu: 0, rssKb: 102400, cpuSec: 10, ageSec: 3600, args, ...o
})

describe('parsing', () => {
  it('reads ps rows with memory, CPU time and age', () => {
    const [r] = parseProcRows(`  4242     1 ${S}   0.0 204800   0:12.50  1-02:03:04 node vite --port 5173`)
    expect(r).toMatchObject({ pid: 4242, ppid: 1, rssKb: 204800, cpuSec: 13, ageSec: 93784, args: 'node vite --port 5173' })
  })
  it('clock formats', () => {
    expect(clockSec('03:04')).toBe(184)
    expect(clockSec('1:02.50')).toBe(63)
    expect(clockSec('2-00:00:01')).toBe(172801)
  })
  it('reads listening ports from lsof', () => {
    expect(parseListeners('p100\nn*:5173\nn127.0.0.1:5174\np200\nn[::1]:3000\n')).toEqual(
      new Map([[100, [5173, 5174]], [200, [3000]]])
    )
  })
})

describe('idle clock', () => {
  it('counts from the last time CPU time moved', () => {
    const c = new IdleClock()
    c.update([row(1, 0, 'x', { cpuSec: 5 })], 0)
    expect(c.update([row(1, 0, 'x', { cpuSec: 5 })], 60_000).get(`1@${S}`)).toBe(60_000)
    expect(c.update([row(1, 0, 'x', { cpuSec: 6 })], 120_000).get(`1@${S}`)).toBe(0)
  })
})

describe('listing and verdicts', () => {
  const rows = [
    row(10, 1, '/Applications/SuperAgent.app/Contents/MacOS/SuperAgent'),
    row(101, 1, 'node vite --port 5173'), // A's dev server, orphaned
    row(102, 50, 'node webpack serve'), // A's, parent alive
    row(201, 1, 'python3 -m http.server 8000'), // B's (finished agent)
    row(301, 1, 'node /Users/me/app/server.js'), // the user's, in no project
    row(401, 1, 'node /proj/.worktrees/x/server.js'), // unclaimed in the project
    row(501, 1, 'node other-project-agent.js'), // another project's agent
    row(50, 1, 'zsh')
  ]
  const owners: Record<number, string> = { 101: 'A', 102: 'A', 201: 'B', 501: 'Z' }
  const base = {
    rows,
    ownerOf: (p: { pid: number }) => owners[p.pid] ?? null,
    chats: new Map([
      ['A', { name: '#181 Header', finished: false, working: false }],
      ['B', { name: '#182 Docs', finished: true, working: false }]
    ]),
    listeners: new Map([[101, [5173]], [301, [3000]], [401, [4000]]]),
    cwdOf: (pid: number) => (pid === 401 ? '/proj/.worktrees/x' : pid === 301 ? '/Users/me/app' : null),
    labelOf: (cwd: string) => folderLabel(cwd, [{ name: 'Proj', path: '/proj' }]),
    ours: new Set([10, 50]),
    idleMs: new Map([[`101@${S}`, IDLE_PROC_MS], [`102@${S}`, IDLE_PROC_MS]]),
    selfPid: 10
  }
  const list = listProcesses(base)
  const by = (pid: number) => list.find((p) => p.pid === pid)
  it('stops an orphaned idle server and a finished agent’s; keeps a live parent’s', () => {
    expect(by(101)).toMatchObject({ verdict: 'stop', flags: ['idle', 'orphan'], ports: [5173] })
    expect(by(201)).toMatchObject({ verdict: 'stop', flags: ['owner-done', 'orphan'] })
    expect(by(102)).toMatchObject({ verdict: 'keep', flags: ['idle'] })
  })
  it('a working agent’s server is never stopped for being idle or orphaned', () => {
    const l = listProcesses({ ...base, chats: new Map([['A', { name: '#181', finished: false, working: true }]]) })
    expect(l.find((p) => p.pid === 101)).toMatchObject({ verdict: 'keep', flags: ['idle'] })
  })
  it('lists servers nobody of ours started, with folder and port, and never marks them stop', () => {
    expect(by(401)).toMatchObject({ owner: 'Proj (agent folder .worktrees/x)', verdict: 'list', ports: [4000], flags: ['unclaimed'] })
    expect(by(301)).toMatchObject({ owner: 'me/app', verdict: 'list', ports: [3000], folder: '/Users/me/app' })
    expect(by(501)).toBeUndefined() // another project's agent: its own Conductor's
    expect(by(10)).toBeUndefined()
  })
  it('a stop request on its own reaches only processes the agents own', () => {
    expect(stoppable(list, [101, 401, 301]).map((p) => p.pid)).toEqual([101])
    expect(stoppable(list, 'idle').map((p) => p.pid).sort()).toEqual([101, 201])
  })
  it('the note', () => {
    expect(stoppedNote(list.filter((p) => p.pid === 101))).toBe('Stopped 1 idle dev server from #181')
    expect(stoppedNote([])).toBeNull()
    expect(processLine(by(101)!)).toContain('port 5173')
  })
})

describe('servers nobody of ours started (the real ones from 2026-11-30)', () => {
  const projects = [
    { name: 'superagent', path: '/Users/me/HOBBY/superagent' },
    { name: 'WePush Creator Manager', path: '/Users/me/HOBBY/wepush/creator-manager' },
    { name: 'levantto-shop', path: '/Users/me/levantto' }
  ]
  const xpy = '/Applications/Xcode.app/Contents/Developer/Library/Frameworks/Python3.framework/Versions/3.9/Resources/Python.app/Contents/MacOS/Python'
  const rows = [
    row(11, 1, 'node driver.mjs', { ageSec: 16 * 3600 }),
    row(12, 1, `${xpy} -m http.server 8765`, { ageSec: 7200 }),
    row(13, 1, 'node /Users/me/HOBBY/wepush/creator-manager/node_modules/.bin/vite', { ageSec: 3 * 86400 }),
    row(14, 1, 'node .next/server.js', { ageSec: 9000 }),
    row(15, 1, 'node serve.mjs', { ageSec: 600 }),
    row(16, 1, '/Applications/Spotify.app/Contents/MacOS/Spotify'),
    row(17, 1, 'node /opt/homebrew/bin/some-daemon'),
    row(18, 1, 'node helper.js') // a busy helper in a project, no port
  ]
  const cwd: Record<number, string> = {
    11: '/Users/me/HOBBY/superagent/.worktrees/wt-old/superagent-desktop/app',
    12: '/Users/me/HOBBY/superagent/landing',
    13: '/Users/me/HOBBY/wepush/creator-manager',
    14: '/Users/me/levantto',
    15: '/private/tmp/compat-e2e-xyz',
    16: '/',
    17: '/',
    18: '/Users/me/HOBBY/wepush/creator-manager'
  }
  const list = listProcesses({
    rows,
    ownerOf: () => null,
    chats: new Map(),
    listeners: new Map([[12, [8765]], [13, [5173]], [14, [3000]], [15, [4301, 4302]], [16, [57621]]]),
    cwdOf: (p) => cwd[p] ?? null,
    labelOf: (c) => folderLabel(c, projects),
    idleMs: new Map([[`11@${S}`, IDLE_PROC_MS], [`13@${S}`, IDLE_PROC_MS]]),
    selfPid: 10
  })
  const by = (pid: number) => list.find((p) => p.pid === pid)
  it('finds each one with a label, and none of them is stopped on its own', () => {
    expect(by(11)).toMatchObject({ owner: 'superagent (agent folder superagent-desktop/app)', flags: ['unclaimed', 'idle'] })
    expect(by(12)).toMatchObject({ owner: 'superagent', ports: [8765] })
    expect(by(13)).toMatchObject({ owner: 'WePush Creator Manager', ports: [5173], flags: ['unclaimed', 'idle'] })
    expect(by(14)).toMatchObject({ owner: 'levantto-shop', ports: [3000] })
    expect(by(15)).toMatchObject({ owner: 'temp folder tmp/compat-e2e-xyz', ports: [4301, 4302] })
    expect(by(16)).toBeUndefined() // an app's own port
    expect(by(17)).toBeUndefined() // a quiet process in a folder nobody knows
    expect(by(18)).toBeUndefined() // a busy helper with no port
    expect(list.every((p) => p.verdict === 'list')).toBe(true)
    expect(stoppable(list, 'idle')).toEqual([])
  })
  it('the person’s click names a pid, or says stop all idle; nothing else counts', () => {
    const now = 1_000_000
    expect(personApproved(list, [13, 14], { text: 'Stop 13 :5173 WePush Creator Manager', at: now }, now).map((p) => p.pid)).toEqual([13])
    expect(personApproved(list, 'idle', { text: 'Stop all idle', at: now }, now).map((p) => p.pid)).toEqual([11, 13])
    expect(personApproved(list, [14], { text: 'thanks', at: now }, now)).toEqual([])
    expect(personApproved(list, [14], { text: 'stop 14', at: now - 11 * 60_000 }, now)).toEqual([])
    expect(personApproved(list, [14], undefined, now)).toEqual([])
    expect(personApproved(list, [1], { text: 'stop 14', at: now }, now)).toEqual([]) // 14 ≠ 1
  })
  it('the ask block: one Stop per server with folder, age and CPU, and Stop all idle', () => {
    const c = stopChoices(list)
    expect(c[0]).toMatchObject({ label: 'Stop 13 :5173 WePush Creator Manager' })
    expect(c[0].hint).toBe('wepush/creator-manager · up 3 d · 0% CPU · idle')
    expect(c[1].label).toBe('Stop 11 superagent')
    expect(c.at(-1)).toMatchObject({ label: 'Stop all idle' })
  })
  it('dev runtimes, not apps', () => {
    expect(devRuntime(`${xpy} -m http.server`)).toBe(true)
    expect(devRuntime('/usr/local/bin/node x.js')).toBe(true)
    expect(devRuntime('/Applications/Visual Studio Code.app/Contents/MacOS/Electron')).toBe(false)
    expect(devRuntime('/usr/libexec/rapportd')).toBe(false)
  })
})
