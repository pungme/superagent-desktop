import { describe, expect, it } from 'vitest'
import { classify, isServiceEmulator, isTestApp, processName } from './agent-leftovers'
import { parseConnections, type Connection, type ProcRow } from './agent-processes'
import { QuietClock, decideIdleStops, stoppedLine } from './idle-sweep'

/** As `ps` showed them on 2026-12-24 (folders shortened). */
const FIREBASE = 'node /Users/me/crew/.superagent/crew-page/node_modules/.bin/firebase emulators:start --config .crew-local.json --only auth,firestore'
const JAVA = 'java -XX:UseAVX=2 -Duser.language=en -jar /Users/me/.cache/firebase/emulators/cloud-firestore-emulator-v1.22.0.jar --host 127.0.0.1 --port 8591'
const S = 'Wed Dec 23 21:24:02 2026'
const row = (pid: number, ppid: number, args: string, o: Partial<ProcRow> = {}): ProcRow => ({
  pid, ppid, start: S, cpu: 0, rssKb: 30_000, cpuSec: 7, ageSec: 38_000, args, ...o
})
const mac = (): ProcRow[] => [
  row(2, 1, '/Applications/SuperAgent.app/Contents/MacOS/SuperAgent'),
  row(40, 1, FIREBASE),
  row(51, 40, JAVA)
]
const SCRATCH = '/Users/me/crew/.superagent/crew-page'

function due(o: {
  minutes?: number
  rows?: ProcRow[]
  cwd?: string | null
  owner?: string
  working?: boolean
  busy?: string[]
  midTurn?: string[]
  ours?: number[]
  conns?: Connection[] | null
  pressure?: boolean
  cpuPerMin?: number
}): number[] {
  const rows = o.rows ?? mac()
  const clock = new QuietClock()
  const minutes = o.minutes ?? 31
  for (let m = 0; m <= minutes; m++) {
    if (o.cpuPerMin) rows[2] = { ...rows[2], cpuSec: rows[2].cpuSec + o.cpuPerMin }
    clock.update(rows, m * 60_000)
  }
  return decideIdleStops({
    rows, now: minutes * 60_000, clock,
    ownerOf: (p) => (o.owner && p.pid !== 2 ? o.owner : null),
    ours: new Set(o.ours ?? [2]),
    listeners: new Map([[40, [4400]], [51, [8591]]]),
    cwdOf: () => (o.cwd === undefined ? SCRATCH : o.cwd),
    busyFolders: o.busy ?? [],
    workingFolders: o.midTurn,
    pressure: o.pressure ?? false,
    selfPid: 2,
    ownerWorking: () => o.working ?? false,
    connections: o.conns === undefined ? [] : o.conns,
    realMb: new Map([[51, 11_000]])
  }).map((s) => s.pid).sort()
}

describe('service emulators', () => {
  it('knows the programs, not what mentions them', () => {
    for (const a of [FIREBASE, JAVA, 'firebase emulators:start', 'npx -y firebase-tools emulators:exec npm-test'])
      expect(isServiceEmulator(a), a).toBe(true)
    for (const a of [
      `/bin/zsh -c eval 'npx firebase emulators:start'`,
      'grep -r cloud-firestore-emulator .',
      'claude -p start the firebase emulators:start please',
      'node server.js',
      'node firebase deploy',
      'java -jar minecraft-server.jar'
    ])
      expect(isServiceEmulator(a), a).toBe(false)
    expect(classify(JAVA)).toBe('emulator')
    expect(isTestApp(JAVA)).toBe(true) // goes at its agent's turn end, as a dev server does
    expect(processName(JAVA)).toBe('Firestore emulator')
  })

  it("a Conductor's open but idle chat in the project folder does not keep it for ever; a working one does", () => {
    const main = ['/Users/me/crew', '/Users/me/crew/.worktrees/wt-1']
    expect(due({ busy: main, midTurn: [] })).toEqual([40, 51])
    expect(due({ busy: main, midTurn: ['/Users/me/crew'] })).toEqual([])
    expect(due({ busy: main, midTurn: ['/Users/me/crew/.worktrees/wt-1'] })).toEqual([40, 51])
    expect(due({ busy: main })).toEqual([]) // not known who works: kept
    // An agent whose own folder it is keeps it, working or not.
    for (const b of [SCRATCH, `${SCRATCH}/sub`, '/Users/me/crew/.superagent'])
      expect(due({ busy: [b], midTurn: [] }), b).toEqual([])
  })

  it("an unused one in an agent's folder goes with what it started, after 30 quiet minutes", () => {
    expect(due({})).toEqual([40, 51])
    expect(due({ minutes: 29 })).toEqual([])
    expect(due({ minutes: 11 })).toEqual([])
    expect(due({ minutes: 11, pressure: true })).toEqual([40, 51])
    expect(due({ cwd: '/Users/me/crew/.worktrees/wt-1/app' })).toEqual([40, 51])
  })

  it('one an agent started goes when that agent is not working, even as its background task', () => {
    // still under the agent, so under Superagent too
    expect(due({ owner: 'chat', ours: [2, 40, 51], cwd: '/Users/me/crew' })).toEqual([40, 51])
    expect(due({ owner: 'chat', working: true })).toEqual([])
    expect(due({ owner: 'chat', working: true, pressure: true, minutes: 600 })).toEqual([])
  })

  it('never one that is in use', () => {
    // the parent is quiet but the database works: both stay
    expect(due({ cpuPerMin: 6 })).toEqual([])
    // a page or an app under test is connected
    const app = [{ pid: 900, local: '127.0.0.1:60000', remote: '127.0.0.1:8591' }, { pid: 51, local: '127.0.0.1:8591', remote: '127.0.0.1:60000' }]
    expect(due({ conns: app })).toEqual([])
    // the emulators talking to each other are not a client
    expect(due({ conns: app.map((c) => (c.pid === 900 ? { ...c, pid: 40 } : c)) })).toEqual([40, 51])
    // nobody could say who is connected
    expect(due({ conns: null })).toEqual([])
    // a live agent works in that folder
    expect(due({ busy: ['/Users/me/crew'] })).toEqual([])
  })

  it("never the person's own", () => {
    expect(due({ cwd: '/Users/me/crew' })).toEqual([])
    expect(due({ cwd: null })).toEqual([])
    // in Superagent's own Terminal pane
    expect(due({ ours: [2, 40, 51] })).toEqual([])
  })

  it('one line says what went', () => {
    const base = { start: S, quietMin: 40, kind: 'service' as const }
    expect(
      stoppedLine([
        { ...base, pid: 40, memMb: 24, args: FIREBASE, root: true },
        { ...base, pid: 51, memMb: 11_000, args: JAVA }
      ])
    ).toBe('Stopped 1 idle test emulator, freed 10.8 GB.')
  })
})

it('reads lsof’s connections', () => {
  expect(parseConnections('p51\nf12\nn127.0.0.1:8591->127.0.0.1:60000\nn*:80\np9\nn[::1]:1->[::1]:2\n')).toEqual([
    { pid: 51, local: '127.0.0.1:8591', remote: '127.0.0.1:60000' },
    { pid: 9, local: '[::1]:1', remote: '[::1]:2' }
  ])
})
