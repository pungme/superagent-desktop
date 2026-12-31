/**
 * The line for a simulator with the real hand-off module: place kept after a call gave up, nobody comes in between,
 * the next agent is told once, what is not used goes on. Only simctl, ps, the store and the clock are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SimOwners } from './sim-owners'
import { UNUSED_MS } from '../shared/sim-handoff'
import { LINE_MAX_MS } from '../shared/sim-line'

const PHONE = 'AAAAAAAA-6FB3-4DB1-A42D-1D79A3CB7D8B'
const w = vi.hoisted(() => ({
  busy: new Set<string>(),
  gone: new Set<string>(),
  done: new Set<string>(),
  closed: new Set<string>(),
  on: true,
  ps: [] as string[],
  owners: null as unknown as SimOwners,
  released: (() => undefined) as (udid: string) => void,
  log: [] as string[]
}))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('./health', () => ({ healthLog: (l: string) => void w.log.push(l) }))
vi.mock('./store', () => ({
  getChat: (id: string) => (w.gone.has(id) ? null : { id, title: id }),
  getDb: () => ({ prepare: () => ({ get: (id: string) => ({ title: id, t: null }) }) })
}))
vi.mock('./simulator', () => ({
  bootDevice: async () => undefined,
  chatsOnSimulator: (u: string) => [w.owners.ownerOf(u)].filter(Boolean),
  isMirroring: () => false,
  listDevices: async () => [{ udid: PHONE, name: 'iPhone 17', state: 'Booted' }],
  noteSimulatorOpen: () => undefined,
  simForChat: (c: string) => w.owners.latestOf(c),
  simulatorsByChat: () => new Map(w.owners.entries().map(([u, o]) => [o.chatId, u])),
  chatHoldingSimulator: (u: string, not?: string) => [w.owners.ownerOf(u)].find((c) => c && c !== not) ?? null,
  knownDeviceNames: () => new Map(),
  noteSimulatorUsed: () => undefined,
  // As the real one does for a device that was just given.
  touchSimulator: (c: string) => {
    const u = w.owners.latestOf(c)
    if (u) w.owners.claim(c, u)
  },
  releaseSimulatorClaims: (u: string) => {
    w.owners.forgetDevice(u)
    w.released(u)
  },
  get simOwners() {
    return w.owners
  }
}))
vi.mock('./sim-cleanup', async () => {
  const { simulatorsNamedByCommands } = await import('../shared/sim-commands')
  return {
    chatFacts: (c: string) => ({ closed: w.closed.has(c), done: w.done.has(c) }),
    clearSimWaiting: () => undefined,
    noteSimWaiting: () => undefined,
    idleRulesOn: () => true,
    isAgentBusy: (c: string) => w.busy.has(c),
    namedByCommands: async (u: string[], off?: Set<string>) => simulatorsNamedByCommands(w.ps, u, off),
    scanSimulators: async () => [
      { udid: PHONE, name: 'iPhone 17', state: w.on ? 'Booted' : 'Shutdown', sizeBytes: 0, lastUsedAt: null }
    ],
    withWarm: (u: string[]) => u,
    leaveWarm: (u: string) => {
      w.owners.forgetDevice(u)
      w.released(u)
      return true
    },
    shutDown: async () => undefined,
    trimSimulators: async () => undefined
  }
})
import {
  afterRelease,
  CUT_MS,
  endJoinedTests,
  joinTests,
  PROMISED_MS,
  QUIET_LONG_MS,
  QUIET_MS,
  pumpLine,
  releaseAtTurnEnd,
  simHoldLines,
  simHolds,
  simulatorUnused,
  simulatorWentOn,
  reservationOver,
  reserveSimulator,
  startSimLine,
  UNTOLD_MS,
  waitForSimulator
} from './sim-handoff'
import { simulatorBeforeShell } from './sim-guard'

const phone = { udid: PHONE, name: 'iPhone 17' }
let t = 0
let told: [string, string][] = []
let saved: string | undefined
let savedRuns: string | undefined
let stoppedAt: Record<string, number> = {}
let limited = new Set<string>()
let turnAt: Record<string, number> = {}
let background = new Set<string>()
let asked: [string, string[]][] = []
let askedHow: [number, boolean][] = []
let mainReached = true
let reach = true
let running = false
const start = (): void =>
  startSimLine({
    load: () => saved,
    save: (j) => void (saved = j),
    loadRuns: () => savedRuns,
    saveRuns: (j) => void (savedRuns = j),
    stoppedAt: (c) => stoppedAt[c] ?? 0,
    limited: (c) => limited.has(c),
    turnAt: (c) => turnAt[c] ?? 0,
    background: (c) => background.has(c),
    askAbout: async (by, covers, minutes, stillRuns) => {
      asked.push([by, covers])
      askedHow.push([minutes, stillRuns])
      return mainReached
    },
    tell: async (c, text) => {
      told.push([c, text])
      if (reach) w.busy.add(c)
      return { ok: reach }
    },
    stopped: () => false,
    runs: () => running,
    now: () => t
  })

beforeEach(() => {
  vi.useFakeTimers()
  t = 1_000_000
  vi.setSystemTime(t)
  Object.assign(w, { busy: new Set(['holder']), gone: new Set(), done: new Set(), closed: new Set(), on: true, ps: [], log: [] })
  w.owners = new SimOwners()
  w.released = afterRelease
  w.owners.claim('holder', PHONE)
  told = []
  saved = savedRuns = undefined
  stoppedAt = {}
  limited = new Set()
  turnAt = {}
  background = new Set()
  asked = []
  askedHow = []
  mainReached = true
  reach = true
  running = false
  start()
})
afterEach(() => vi.useRealTimers())

const owner = (): string | null => w.owners.ownerOf(PHONE)
const later = (ms: number): void => void vi.setSystemTime((t += ms))
/** a, then b ask in vain and go idle. */
const queued = async (...chats: string[]): Promise<string[]> => {
  const said: string[] = []
  for (const c of chats) {
    const r = await waitForSimulator(c, phone)
    if (!r.took) said.push(r.text)
    later(1000)
  }
  return said
}
const holderEnds = async (): Promise<void> => {
  w.busy.delete('holder')
  await releaseAtTurnEnd('holder')
  await pumpLine()
}

describe('the line for a simulator', () => {
  it('says the place, and that it need not ask again', async () => {
    const [a, b] = await queued('a', 'b')
    expect(a).toMatch(/still working at holder.*You are next in line and keep your place.*Do not call this again/)
    expect(b).toContain('You are 2nd in line')
  })

  it('goes to the first who asked, who is told once; the second when the first is through', async () => {
    await queued('a', 'b')
    await holderEnds()
    expect([owner(), told.map((x) => x[0])]).toEqual(['a', ['a']])
    expect(told[0][1]).toContain(PHONE)
    await pumpLine()
    expect(told).toHaveLength(1)
    later(60_000)
    expect(reserveSimulator('a', PHONE)).toBe(true)
    reservationOver('a', PHONE)
    w.busy.delete('a')
    await releaseAtTurnEnd('a')
    await pumpLine()
    expect([owner(), told.map((x) => x[0])]).toEqual(['b', ['a', 'b']])
  })

  it('nobody comes in between, not even at the very moment it is let go', async () => {
    await queued('a')
    w.released = (u) => {
      afterRelease(u)
      expect(reserveSimulator('new', PHONE)).toBe(false)
    }
    await holderEnds()
    expect(owner()).toBe('a')
    // Off and just given: still not the newcomer's.
    w.on = false
    const r = await waitForSimulator('new', phone)
    expect(r.took).toBe(false)
    expect(owner()).toBe('a')
  })

  it('free but somebody asked before: a newcomer goes behind', async () => {
    await queued('a')
    w.owners.forgetDevice(PHONE)
    expect(reserveSimulator('new', PHONE)).toBe(false)
    expect((await waitForSimulator('new', phone)).took).toBe(false)
    await pumpLine()
    expect(owner()).toBe('a')
  })

  it('one whose turn ends within two seconds of getting it does not lose it again', async () => {
    await queued('a')
    w.busy.add('a')
    await holderEnds()
    expect([owner(), told]).toEqual(['a', []])
    w.busy.delete('a')
    await releaseAtTurnEnd('a')
    expect(owner()).toBe('a')
    await pumpLine()
    expect(told.map((x) => x[0])).toEqual(['a'])
    await releaseAtTurnEnd('a')
    expect(owner()).toBe('a')
  })

  it('one that is busy elsewhere lets the next go first and keeps its place', async () => {
    await queued('a', 'b')
    w.busy.add('a')
    await holderEnds()
    later(UNTOLD_MS)
    await pumpLine()
    expect([owner(), told.map((x) => x[0])]).toEqual(['b', ['b']])
    w.busy.clear()
    later(20_000)
    await releaseAtTurnEnd('b')
    await pumpLine()
    expect(owner()).toBe('a')
  })

  it('told and not used goes on; so does one that cannot be told, or is finished or gone', async () => {
    await queued('a', 'b')
    await holderEnds()
    later(PROMISED_MS)
    await pumpLine()
    expect(owner()).toBe('b')

    await queued('c', 'd', 'e')
    w.done.add('c')
    w.gone.add('d')
    reach = false
    w.busy.delete('b')
    later(20_000)
    await releaseAtTurnEnd('b')
    await pumpLine()
    await pumpLine()
    expect(told.map((x) => x[0])).toEqual(['a', 'b', 'e'])
    expect(owner()).toBeNull()
  })

  it('an open call gets it by itself, ahead of the ones behind it, and no message is sent', async () => {
    vi.stubEnv('VITEST', '')
    w.busy.add('a').add('b')
    const got: string[] = []
    for (const c of ['a', 'b']) void waitForSimulator(c, phone).then((r) => r.took && got.push(c))
    await vi.advanceTimersByTimeAsync(10_000)
    w.busy.delete('holder')
    await releaseAtTurnEnd('holder')
    await vi.advanceTimersByTimeAsync(4_000)
    vi.unstubAllEnvs()
    expect([owner(), got, told]).toEqual(['a', ['a'], []])
  })

  it('never taken from one that works or tests, whoever waits', async () => {
    await queued('a')
    await pumpLine()
    expect(owner()).toBe('holder')
    w.busy.delete('holder')
    w.ps = [`/usr/bin/xcodebuild test -destination platform=iOS Simulator,id=${PHONE}`]
    await releaseAtTurnEnd('holder')
    await pumpLine()
    expect([owner(), told]).toEqual(['holder', []])
  })

  it('while it is being started it is nobody else’s, off as it is', async () => {
    w.owners.forgetDevice(PHONE)
    w.on = false
    w.busy.add('a')
    expect(reserveSimulator('a', PHONE)).toBe(true)
    expect((await waitForSimulator('b', phone)).took).toBe(false)
    expect(owner()).toBe('a')
  })

  it('not used for ten minutes while its agent does other things: it goes on, and the agent is told', async () => {
    await queued('a')
    later(UNUSED_MS - 5_000)
    await pumpLine()
    expect(owner()).toBe('holder')
    running = true
    later(5_000)
    await pumpLine()
    expect(owner()).toBe('holder')
    running = false
    await pumpLine()
    expect([owner(), told.map((x) => x[0])]).toEqual(['a', ['a']])
    expect(await simulatorWentOn('holder')).toMatch(/iPhone simulator went to a: you had not used it for 10 minutes/)
    expect(await simulatorWentOn('holder')).toBeNull()
  })

  it('the agent that lost it is told before a script that hides the device id runs, once', async () => {
    const bash = (command: string, chat = 'holder'): Promise<string | null> =>
      simulatorBeforeShell('Bash', { command }, chat)
    await queued('a')
    expect(await bash('./ios-run.sh')).toBeNull()
    later(UNUSED_MS)
    await pumpLine()
    expect(owner()).toBe('a')
    expect(await bash('git status')).toBeNull()
    expect(await bash('./ios-run.sh', 'a')).toBeNull()
    expect(await bash('./ios-run.sh')).toMatch(/^Not run: The iPhone simulator went to a: .*run it again as it is\.$/)
    expect(await bash('./ios-run.sh')).toBeNull()
    // Naming the device is refused as before, however often.
    for (let i = 0; i < 2; i++) expect(await bash(`xcrun simctl install ${PHONE} x.app`)).toMatch(/in use by "a"/)
  })

  it('used in between, or waited for by nobody: it stays', async () => {
    later(3 * UNUSED_MS)
    await pumpLine()
    expect(owner()).toBe('holder')
    w.owners.claim('holder', PHONE)
    await queued('a')
    await pumpLine()
    expect(owner()).toBe('holder')
  })

  it('a restart keeps the line', async () => {
    await queued('a', 'b')
    start()
    await holderEnds()
    expect([owner(), told.map((x) => x[0])]).toEqual(['a', ['a']])
  })
})

/** The turn of an agent that was given the device ends without using it. */
const turnEnds = async (c: string): Promise<void> => {
  w.busy.delete(c)
  await releaseAtTurnEnd(c)
}
const waiting = async (): Promise<string[]> => (await simHolds())[0]?.waiting ?? []

describe('a woken agent with nothing to do', () => {
  it('does not keep the device for five minutes: seconds after its turn the next one has it', async () => {
    await queued('a', 'b')
    await holderEnds()
    later(5_000)
    await turnEnds('a')
    await pumpLine()
    expect(owner()).toBe('a')
    later(10_000)
    await pumpLine()
    expect([owner(), told.map((x) => x[0])]).toEqual(['b', ['a', 'b']])
  })

  it('keeps it while its turn runs or a command uses it, and when only the turn before ended', async () => {
    await queued('a', 'b')
    await holderEnds()
    later(1_000)
    // The end of the turn before arrives late; the woken one is running.
    w.busy.delete('a')
    await releaseAtTurnEnd('a')
    w.busy.add('a')
    later(60_000)
    await pumpLine()
    expect(owner()).toBe('a')
    w.busy.delete('a')
    w.ps = [`/usr/bin/xcodebuild test -destination platform=iOS Simulator,id=${PHONE}`]
    await pumpLine()
    expect(owner()).toBe('a')
  })
})

describe('one agent tests for others', () => {
  it('they leave the line and are never woken; the run comes at the earliest of their places', async () => {
    await queued('b', 'other', 'c', 'run')
    const r = await joinTests('run', ['b', 'c'], 'iPhone')
    expect(r).toEqual({ ok: true, device: 'iPhone', place: 1, left: ['b', 'c'], keep: [] })
    expect(await waiting()).toEqual(['run', 'other'])
    await holderEnds()
    expect([owner(), told.map((x) => x[0])]).toEqual(['run', ['run']])
    expect((await waitForSimulator('run', phone)).took).toBe(true)
    w.owners.claim('run', PHONE, t + 1)
    later(60_000)
    await pumpLine()
    await turnEnds('run')
    await pumpLine()
    expect([owner(), told.map((x) => x[0])]).toEqual(['other', ['run', 'other']])
    expect(await waiting()).toEqual([])
  })

  it("never past another project's agent that was before all of them", async () => {
    await queued('other', 'b', 'c')
    const r = await joinTests('c', ['b'], 'iPhone')
    expect(r).toMatchObject({ place: 2, left: ['b'] })
    await holderEnds()
    expect(owner()).toBe('other')
  })

  it('one that never asked can run it, in the place of those it covers', async () => {
    await queued('b', 'c', 'other')
    expect(await joinTests('run', ['b', 'c'], 'iPhone')).toMatchObject({ place: 1, left: ['b', 'c'] })
    expect(await waiting()).toEqual(['run', 'other'])
  })

  it('never takes the device from one that works or tests, one of them included', async () => {
    await queued('b', 'c')
    expect(await joinTests('b', ['c', 'holder'], 'iPhone')).toMatchObject({ place: 1, left: ['c'], keep: ['holder'] })
    expect(owner()).toBe('holder')
    w.busy.delete('holder')
    w.ps = [`/usr/bin/xcodebuild test -destination platform=iOS Simulator,id=${PHONE}`]
    await pumpLine()
    expect(owner()).toBe('holder')
  })

  it('one that was just given the device and does not use it gives it to the run', async () => {
    await queued('b', 'other', 'run')
    await holderEnds()
    later(5_000)
    w.busy.delete('b')
    expect(await joinTests('run', ['b'], 'iPhone')).toMatchObject({ place: 0, left: ['b'], keep: [] })
    expect(owner()).toBe('run')
    expect(await waiting()).toEqual(['other'])
  })

  it('one that was given it and works keeps it, and the run waits its turn', async () => {
    await queued('b', 'other', 'run')
    await holderEnds()
    later(5_000)
    expect(await joinTests('run', ['b'], 'iPhone')).toMatchObject({ place: 2, left: [], keep: ['b'] })
    expect(owner()).toBe('b')
  })

  it('an open call of a covered agent ends with who tests for it, and it does not join again by itself', async () => {
    vi.stubEnv('VITEST', '')
    w.busy.add('b').add('run')
    let text = ''
    void waitForSimulator('b', phone).then((r) => !r.took && (text = r.text))
    await vi.advanceTimersByTimeAsync(3_000)
    await joinTests('run', ['b'], 'iPhone')
    await vi.advanceTimersByTimeAsync(3_000)
    vi.unstubAllEnvs()
    expect(text).toMatch(/^Not waiting for the iPhone simulator any more: run runs your simulator checks/)
    expect(await waiting()).toEqual(['run'])
    // Left out of the run: it asks for itself, at the end.
    await waitForSimulator('b', phone)
    expect(await waiting()).toEqual(['run', 'b'])
  })

  it('the run is closed before its turn, or ends without using it: the others have their places back', async () => {
    await queued('b', 'other', 'c')
    await joinTests('c', ['b'], 'iPhone')
    w.gone.add('c')
    await pumpLine()
    expect(await waiting()).toEqual(['b', 'other'])

    await joinTests('run', ['b'], 'iPhone')
    await holderEnds()
    expect(owner()).toBe('run')
    later(5_000)
    await turnEnds('run')
    later(15_000)
    await pumpLine()
    expect(owner()).toBe('b')
  })

  it('a broken record of who is covered is left out', () => {
    for (const bad of ['{', 'null', '{}', '[null]', `[{"udid":"${PHONE}","by":"x","at":1,"covers":[]}]`]) {
      savedRuns = bad
      start()
      expect(simHoldLines((c) => ({ name: c, own: true })).join()).not.toContain('tests for')
    }
  })

  it('a restart keeps who is covered', async () => {
    await queued('b', 'c')
    await joinTests('c', ['b'], 'iPhone')
    start()
    w.gone.add('c')
    await pumpLine()
    expect(await waiting()).toEqual(['b'])
  })

  it('nothing changes for a finished one, or when none of them waits for that device', async () => {
    await queued('b', 'c')
    w.done.add('run')
    expect(await joinTests('run', ['b', 'c'], 'iPhone')).toMatchObject({ ok: false })
    expect(await joinTests('x', ['y'], 'iPhone')).toMatchObject({ ok: false })
    expect(await joinTests('b', ['c'], 'iPad Pro')).toMatchObject({ ok: false })
    expect(await waiting()).toEqual(['b', 'c'])
  })

  it('the holder is not one of those who wait', async () => {
    vi.stubEnv('VITEST', '')
    w.busy.add('a')
    void waitForSimulator('a', phone)
    await vi.advanceTimersByTimeAsync(100)
    w.busy.delete('holder')
    await releaseAtTurnEnd('holder')
    const [q] = await simHolds()
    expect([q.holder, q.waiting]).toEqual(['a', []])
    await vi.advanceTimersByTimeAsync(3_000)
    vi.unstubAllEnvs()
  })
})

/** sim_boot, as mcp.ts does it: reserved, then on (or not), then the reservation is over. */
const boots = (c: string, works = true): void => {
  expect(reserveSimulator(c, PHONE)).toBe(true)
  w.on = works
  reservationOver(c, PHONE)
}
const tick = async (ms = 5_000): Promise<void> => {
  later(ms)
  await pumpLine()
}
/** b, c and other wait; run tests for b and c, was woken and works. */
const runs = async (): Promise<void> => {
  await queued('b', 'c', 'other')
  await joinTests('run', ['b', 'c'], 'iPhone')
  await holderEnds()
  expect(owner()).toBe('run')
}

describe('a joined run that ends without results: who it covered is back in the old order and woken', () => {
  it('P1: the agent is closed after sim_boot', async () => {
    await runs()
    later(1_000)
    boots('run')
    await tick()
    w.busy.delete('run')
    w.closed.add('run')
    await tick()
    await pumpLine()
    expect([owner(), told.map((x) => x[0])]).toEqual(['b', ['run', 'b']])
    expect(told[1][1]).toContain('run was to run your simulator checks and did not finish')
    expect(await waiting()).toEqual(['c', 'other'])
    // The one after b hears the same, the one that was never covered does not.
    await tick(20_000)
    await turnEnds('b')
    await pumpLine()
    expect(told[2][0]).toBe('c')
    expect(told[2][1]).toContain('did not finish')
    await tick(20_000)
    await turnEnds('c')
    await pumpLine()
    expect(told[3][0]).toBe('other')
    expect(told[3][1]).not.toContain('did not finish')
  })

  it('P3: it held the device already when it joined, and is closed in the middle', async () => {
    await queued('b', 'c')
    expect(await joinTests('holder', ['b', 'c'], 'iPhone')).toMatchObject({ place: 0, left: ['b', 'c'] })
    await tick(60_000)
    expect(await waiting()).toEqual([])
    w.busy.delete('holder')
    w.closed.add('holder')
    await tick()
    await pumpLine()
    expect(owner()).toBe('b')
    expect(await waiting()).toEqual(['c'])
  })

  it('P5: one that was offered the device but is busy with something else leaves the line like the others', async () => {
    await queued('b', 'other', 'run')
    w.busy.add('b')
    await holderEnds()
    expect([owner(), told]).toEqual(['b', []])
    expect(await joinTests('run', ['b'], 'iPhone')).toMatchObject({ place: 0, left: ['b'], keep: [] })
    await tick(120_000)
    expect(owner()).toBe('run')
    expect(await waiting()).toEqual(['other'])
  })

  it('it is stopped; a stop it goes on from ends nothing', async () => {
    await runs()
    boots('run')
    await tick()
    stoppedAt.run = t + 1_000
    await tick(10_000) // sent on at once: it works
    await tick()
    expect(await waiting()).toEqual(['other'])
    later(1_000)
    stoppedAt.run = t
    w.busy.delete('run')
    await tick(1_000)
    await pumpLine()
    expect([owner(), await waiting()]).toEqual(['b', ['c', 'other']])
  })

  it('its boot fails and its turn ends', async () => {
    await runs()
    later(20_000)
    boots('run', false)
    await turnEnds('run')
    await tick()
    await pumpLine()
    expect([owner(), await waiting()]).toEqual(['b', ['c', 'other']])
  })

  it('its boot fails and it works on: nothing is given up before its turn ends, then they are next', async () => {
    await runs()
    later(20_000)
    boots('run', false)
    await tick()
    await tick()
    // Off and waited for, the device went on; the run is still its own to finish.
    expect([owner(), await waiting()]).toEqual(['other', []])
    await turnEnds('run')
    await tick()
    expect(await waiting()).toEqual(['b', 'c'])
  })

  it('a second try at the boot that works goes on with the run', async () => {
    await runs()
    later(20_000)
    boots('run', false)
    boots('run')
    await tick()
    await turnEnds('run')
    await pumpLine()
    expect([owner(), await waiting()]).toEqual(['other', []])
  })

  it('a usage limit cuts it off and it does not go on; one that goes on keeps the run', async () => {
    await runs()
    boots('run')
    await tick(20_000)
    limited.add('run')
    await turnEnds('run')
    await tick(30_000)
    w.busy.add('run') // another account took over
    limited.clear()
    await tick(CUT_MS)
    expect(await waiting()).toEqual([])
    limited.add('run')
    await turnEnds('run')
    await tick(CUT_MS)
    expect((await waiting()).concat(owner() ?? '').sort()).toEqual(['b', 'c', 'other'])
  })

  it('Superagent restarts after the device was given and before the boot: offered again, and still safe', async () => {
    await runs()
    w.busy.clear()
    reach = false
    start()
    await tick()
    await pumpLine()
    // It cannot be reached any more: nobody is lost.
    expect(told.map((x) => x[0])).toEqual(expect.arrayContaining(['run', 'b']))
    reach = true
    told = []
    start()
    await tick()
    expect(told.every((x) => x[0] !== 'run')).toBe(true)
  })

  it('Superagent restarts in the middle of the run: it goes on, or the others are back after two minutes', async () => {
    await runs()
    boots('run')
    await tick()
    const [line, kept] = [saved, savedRuns]
    start()
    await tick(CUT_MS / 2)
    await tick(CUT_MS)
    expect(await waiting()).toEqual(['other']) // sent on by the restart: it works
    saved = line
    savedRuns = kept
    w.busy.clear()
    start()
    await tick(CUT_MS / 2)
    expect((await waiting()).includes('c')).toBe(false)
    await tick(CUT_MS)
    await pumpLine()
    // The device was free meanwhile, so the one behind them has it; they are next, in their order.
    expect([owner(), await waiting()]).toEqual(['other', ['b', 'c']])
    w.busy.delete('other')
    await tick(20_000)
    await releaseAtTurnEnd('other')
    await pumpLine()
    expect([owner(), told.at(-1)?.[0]]).toEqual(['b', 'b'])
  })

  it('Superagent restarts when its turn was over and only the report is missing: nobody is woken for nothing', async () => {
    await runs()
    boots('run')
    await tick(20_000)
    await turnEnds('run')
    await pumpLine()
    told = []
    start()
    await tick(3 * CUT_MS)
    expect(told.filter((x) => x[0] !== 'other')).toEqual([])
  })
})

describe('a joined run goes back once at most', () => {
  it('not after its results were reported, nor when it is done, though it is closed later', async () => {
    for (const end of ['reported', 'done']) {
      await runs()
      boots('run')
      await tick(20_000)
      if (end === 'done') w.done.add('run')
      else expect(endJoinedTests('run', 'reported')).toEqual(['b', 'c'])
      await tick()
      w.busy.delete('run')
      w.closed.add('run')
      await releaseAtTurnEnd('run')
      await tick()
      await pumpLine()
      expect(told.map((x) => x[0])).toEqual(['run', 'other'])
      expect(savedRuns).toBe('[]')
      Object.assign(w, { busy: new Set(['holder']), done: new Set(), closed: new Set() })
      w.owners = new SimOwners()
      w.owners.claim('holder', PHONE)
      saved = savedRuns = undefined
      told = []
      start()
    }
  })

  it('one that is closed, or had its own turn meanwhile, does not go back', async () => {
    await queued('b', 'c', 'd', 'e')
    await joinTests('run', ['b', 'c', 'd', 'e'], 'iPhone')
    await holderEnds()
    boots('run')
    await tick()
    w.closed.add('b')
    // c asked for itself and had it, then gave it back.
    await waitForSimulator('c', phone)
    await tick(20_000)
    await turnEnds('run')
    await pumpLine()
    expect(owner()).toBe('c')
    await tick(20_000)
    await turnEnds('c')
    w.closed.add('run')
    await tick()
    await pumpLine()
    expect(owner()).toBe('d')
    expect(await waiting()).toEqual(['e'])
    await tick()
    expect(told.map((x) => x[0]).filter((x) => x === 'b')).toEqual([])
    expect(told.map((x) => x[0]).filter((x) => x === 'c')).toHaveLength(1)
  })

  it('given up by the Conductor: back in line; a second time says so and changes nothing', async () => {
    await runs()
    boots('run')
    await tick(20_000)
    await turnEnds('run')
    expect(endJoinedTests('run', 'failed')).toEqual(['b', 'c'])
    await pumpLine()
    expect(endJoinedTests('run', 'failed')).toBeNull()
    expect((await waiting()).filter((c) => c === 'c')).toEqual(['c'])
  })

  it("the project's Conductor reads who tests for whom, another project's does not", async () => {
    await runs()
    const mine = (c: string): { name: string; own: boolean } => ({ name: `#${c}`, own: true })
    expect(simHoldLines(mine).join('\n')).toContain('#run tests for #b, #c (working); results not reported yet')
    expect(simHoldLines(() => null).join('\n')).not.toContain('tests for')
    endJoinedTests('run', 'reported')
    expect(simHoldLines(mine).join('\n')).not.toContain('tests for')
  })
})

describe('a script that hides the device, started right after the wake-up', () => {
  it('keeps the device while it runs, though the turn ended at once', async () => {
    await queued('b', 'other')
    await holderEnds()
    later(3_000)
    // What simulator.ts touchSimulator does now while the device is only promised.
    expect(simulatorUnused(PHONE)).toBe(true)
    w.owners.claim('b', PHONE)
    expect(simulatorUnused(PHONE)).toBe(false)
    running = true
    await tick(2_000)
    later(3_000)
    await turnEnds('b')
    for (let i = 0; i < 12; i++) await tick()
    expect(owner()).toBe('b')
    running = false
    await tick()
    expect(owner()).toBe('other')
  })
})

describe('review 2, finding 1: a build or a look at the devices is no beginning', () => {
  const build = (c: string): Promise<string | null> =>
    simulatorBeforeShell('Bash', { command: 'xcodebuild build -scheme App -destination generic/platform=iOS' }, c)
  const back = async (): Promise<unknown> => {
    for (let i = 0; i < 4; i++) await tick(60_000)
    // b had it, was woken and works; c and the one that was never covered wait.
    return [owner(), await waiting(), told.map((x) => x[0])]
  }
  const inOrder = ['b', ['c', 'other'], ['run', 'b']]

  it('R1b: joined, built, then the boot fails: the covered agents are back', async () => {
    await runs()
    later(3_000)
    w.on = false
    expect(await build('run')).toBeNull()
    await tick()
    later(60_000)
    boots('run', false)
    await turnEnds('run')
    expect(await back()).toEqual(inOrder)
  })

  it('R13: the build fails and it never boots', async () => {
    await runs()
    later(3_000)
    w.on = false
    await build('run')
    await tick()
    later(60_000)
    await turnEnds('run')
    expect(await back()).toEqual(inOrder)
  })

  it('the same when its turn ends within seconds and nobody else waits', async () => {
    await queued('b')
    await joinTests('run', ['b'], 'iPhone')
    await holderEnds()
    later(3_000)
    w.on = false
    await build('run')
    await tick()
    await turnEnds('run')
    for (let i = 0; i < 6; i++) await tick()
    await pumpLine()
    expect([owner(), told.map((x) => x[0])]).toEqual(['b', ['run', 'b']])
  })

  it('the device goes on while it builds in its turn: the run stays, and so does its place', async () => {
    await runs()
    later(3_000)
    w.on = false
    await build('run')
    for (let i = 0; i < 6; i++) await tick()
    expect([owner(), told.map((x) => x[0])]).toEqual(['other', ['run', 'other']])
    await queued('late')
    await waitForSimulator('run', phone)
    expect(await waiting()).toEqual(['run', 'late'])
    w.on = true
    await turnEnds('other')
    await pumpLine()
    boots('run')
    await tick()
    expect(JSON.parse(savedRuns!)).toMatchObject([{ by: 'run', started: true, covers: [{ chatId: 'b' }, { chatId: 'c' }] }])
  })

  it('N2: the device was on: the coordinator that built in the background has its place too', async () => {
    await runs()
    later(20_000)
    await build('run')
    await tick()
    background.add('run')
    await turnEnds('run')
    await tick()
    expect(owner()).toBe('other')
    await queued('late')
    w.busy.add('run')
    background.clear()
    await waitForSimulator('run', phone)
    expect(await waiting()).toEqual(['run', 'late'])
  })

  it('a build that goes on in the background after the turn keeps the run, and its place when it asks again', async () => {
    await runs()
    later(20_000)
    w.on = false
    await build('run')
    await tick()
    background.add('run')
    await turnEnds('run')
    await tick()
    expect([owner(), await waiting()]).toEqual(['other', []])
    await queued('late')
    w.busy.add('run')
    background.clear()
    await waitForSimulator('run', phone)
    expect(await waiting()).toEqual(['run', 'late'])
    expect(told.map((x) => x[0])).toEqual(['run', 'other'])
  })
})

describe('review 2, finding 2: a turn that ends without a report', () => {
  /** other does its own test and is through. */
  const quiet = async (ms: number): Promise<void> => {
    for (let i = 0; i < ms / 60_000; i++) {
      await tick(60_000)
      if (owner() === 'other') await turnEnds('other')
    }
  }
  it('R6: the Conductor is asked once, after a quarter of an hour, and nobody goes back by code', async () => {
    await runs()
    boots('run')
    await tick(20_000)
    await turnEnds('run')
    await quiet(QUIET_MS - 60_000)
    expect(asked).toEqual([])
    await quiet(120_000)
    expect(asked).toEqual([['run', ['b', 'c']]])
    await quiet(10 * QUIET_MS)
    start()
    await quiet(2 * QUIET_MS)
    expect(asked).toHaveLength(1)
    expect(told.map((x) => x[0])).toEqual(['run', 'other'])
  })

  it('R11: also when the process died and no turn end was heard', async () => {
    await runs()
    boots('run')
    await tick(20_000)
    w.busy.delete('run')
    await quiet(QUIET_MS + 120_000)
    expect(asked).toEqual([['run', ['b', 'c']]])
  })

  it('not while its build or a test runs, nor when it works again; a Conductor that is not reached is asked later', async () => {
    await runs()
    boots('run')
    await tick(20_000)
    background.add('run')
    w.busy.delete('run')
    await quiet(2 * QUIET_MS)
    background.clear()
    w.ps = [`/usr/bin/xcodebuild test -destination platform=iOS Simulator,id=${PHONE}`]
    w.busy.add('run')
    await tick()
    w.busy.delete('run')
    w.on = true
    await quiet(2 * QUIET_MS)
    expect(asked).toEqual([])
    w.ps = []
    mainReached = false
    await quiet(120_000)
    expect(asked).toHaveLength(1)
    await quiet(QUIET_MS / 2)
    expect(asked).toHaveLength(1)
    mainReached = true
    await quiet(3 * QUIET_MS)
    expect(asked).toHaveLength(2)
  })

  it('R10: a stop that takes seven seconds to end the turn is still a stop', async () => {
    await runs()
    turnAt.run = t
    boots('run')
    await tick(20_000)
    later(1_000)
    stoppedAt.run = t
    await tick(7_000)
    await turnEnds('run')
    await tick()
    // Its device went to the one in line as the turn ended; they are next.
    expect([owner(), await waiting()]).toEqual(['other', ['b', 'c']])
  })

  it('R10: a newer turn after the stop goes on with the run, however short', async () => {
    await runs()
    turnAt.run = t
    boots('run')
    await tick(20_000)
    stoppedAt.run = t + 1_000
    turnAt.run = t + 2_000
    later(3_000)
    await turnEnds('run')
    await tick()
    expect(told.map((x) => x[0])).toEqual(['run', 'other'])
    // Nobody is back in line, and the run is still open.
    expect(await waiting()).toEqual([])
    expect(JSON.parse(savedRuns!)).toMatchObject([{ by: 'run', covers: [{ chatId: 'b' }, { chatId: 'c' }] }])
  })

  it('N8: it works again after the question and ends again without a report: asked again', async () => {
    await runs()
    boots('run')
    await tick(20_000)
    await turnEnds('run')
    await quiet(QUIET_MS + 120_000)
    expect(asked).toHaveLength(1)
    w.busy.add('run')
    await tick()
    await turnEnds('run')
    await quiet(QUIET_MS - 60_000)
    expect(asked).toHaveLength(1)
    await quiet(10 * QUIET_MS)
    expect(asked).toHaveLength(2)
  })

  it.each([true, false])('N3: a background task that never ends is asked about after 45 minutes, begun: %s', async (begun) => {
    await runs()
    later(20_000)
    w.on = begun
    if (begun) boots('run')
    await tick()
    background.add('run')
    await turnEnds('run')
    await quiet(QUIET_LONG_MS - 120_000)
    expect(asked).toEqual([])
    const before = [owner(), told.length]
    await quiet(10 * QUIET_LONG_MS)
    expect([asked, askedHow]).toEqual([[['run', ['b', 'c']]], [[45, true]]])
    // Only a question: the run, the line and the device are as before.
    expect([owner(), told.length]).toEqual(before)
    expect(await waiting()).toEqual([])
    expect(JSON.parse(savedRuns!)).toMatchObject([{ by: 'run', covers: [{ chatId: 'b' }, { chatId: 'c' }] }])
  })

  it('N3: not while it waits for its turn in line', async () => {
    await queued('b', 'c')
    await joinTests('run', ['b', 'c'], 'iPhone')
    background.add('run')
    w.ps = [`/usr/bin/xcodebuild test -destination platform=iOS Simulator,id=${PHONE}`]
    for (let i = 0; i < 60; i++) await tick(60_000)
    expect(await waiting()).toEqual(['run'])
    expect(asked).toEqual([])
  })
})

describe('review 2, finding 3: more agents joined to a run whose results are not in', () => {
  const second = async (): Promise<void> => {
    await queued('b', 'other')
    await joinTests('run', ['b'], 'iPhone')
    await holderEnds()
    boots('run')
    await tick(20_000)
    await turnEnds('run')
    await pumpLine()
    expect(owner()).toBe('other')
    await queued('c')
    await joinTests('run', ['c'], 'iPhone')
  }
  it('R2: the second turn never uses the device: they are back', async () => {
    await second()
    await tick(20_000)
    await turnEnds('other')
    await tick()
    expect(owner()).toBe('run')
    await tick(20_000)
    await turnEnds('run')
    await pumpLine()
    expect([owner(), await waiting()]).toEqual(['b', ['c']])
  })

  it('R9: marked done while it still waits for the second: they are back', async () => {
    await second()
    w.done.add('run')
    await tick()
    expect(await waiting()).toEqual(['b', 'c'])
  })

  it('it uses the device at that moment: they are in the run that goes on', async () => {
    await runs()
    boots('run')
    await tick(20_000)
    await joinTests('run', ['other'], 'iPhone')
    expect(JSON.parse(savedRuns!)[0]).toMatchObject({ started: true, covers: [{ chatId: 'b' }, { chatId: 'c' }, { chatId: 'other' }] })
    w.done.add('run')
    await tick()
    expect([savedRuns, await waiting()]).toEqual(['[]', []])
  })
})

it('review 2, finding 4 (R3): a usage limit and a restart inside two minutes: they are back', async () => {
  await runs()
  boots('run')
  await tick(20_000)
  limited.add('run')
  await turnEnds('run')
  await tick(30_000)
  start()
  await tick(CUT_MS)
  expect((await waiting()).concat(owner() ?? '').sort()).toEqual(['b', 'c', 'other'])
})

describe('review 2, finding 5: no place is lost', () => {
  it('R5: cut off while it waits in line, the coordinator keeps its own place and is told what is left to do', async () => {
    await queued('b', 'other', 'run', 'late')
    await joinTests('run', ['b'], 'iPhone')
    expect(await waiting()).toEqual(['run', 'other', 'late'])
    limited.add('run')
    await releaseAtTurnEnd('run')
    await tick(CUT_MS)
    expect(await waiting()).toEqual(['b', 'other', 'run', 'late'])
    limited.clear()
    await holderEnds()
    for (const c of ['b', 'other']) {
      expect(owner()).toBe(c)
      await tick(20_000)
      await turnEnds(c)
      await pumpLine()
    }
    expect([owner(), told.at(-1)?.[0]]).toEqual(['run', 'run'])
    expect(told.at(-1)?.[1]).toContain('run only your own checks')
  })

  it('a limit in the middle of the build has the same two minutes', async () => {
    await runs()
    later(20_000)
    w.on = false
    limited.add('run')
    await turnEnds('run')
    await tick(30_000)
    expect(told.map((x) => x[0])).toEqual(['run', 'other'])
    await tick(CUT_MS)
    expect(await waiting()).toEqual(['b', 'c', 'run'])
  })

  it('R4: back at a place more than six hours old, a restart keeps it, for six hours from the return', async () => {
    await runs()
    boots('run')
    await tick()
    later(LINE_MAX_MS + 60_000)
    w.busy.delete('run')
    w.closed.add('run')
    await tick()
    await pumpLine()
    expect([owner(), (await waiting())[0]]).toEqual(['b', 'c'])
    start()
    expect((await waiting())[0]).toBe('c')
    later(LINE_MAX_MS)
    start()
    expect(await waiting()).not.toContain('c')
  })
})
