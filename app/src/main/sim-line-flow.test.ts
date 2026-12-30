/**
 * The line for a simulator with the real hand-off module: place kept after a call gave up, nobody comes in between,
 * the next agent is told once, what is not used goes on. Only simctl, ps, the store and the clock are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SimOwners } from './sim-owners'
import { UNUSED_MS } from '../shared/sim-handoff'

const PHONE = 'AAAAAAAA-6FB3-4DB1-A42D-1D79A3CB7D8B'
const w = vi.hoisted(() => ({
  busy: new Set<string>(),
  gone: new Set<string>(),
  done: new Set<string>(),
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
  touchSimulator: () => undefined,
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
    chatFacts: (c: string) => ({ closed: false, done: w.done.has(c) }),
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
  joinTests,
  PROMISED_MS,
  pumpLine,
  releaseAtTurnEnd,
  simHolds,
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
let reach = true
let running = false
const start = (): void =>
  startSimLine({
    load: () => saved,
    save: (j) => void (saved = j),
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
  Object.assign(w, { busy: new Set(['holder']), gone: new Set(), done: new Set(), on: true, ps: [], log: [] })
  w.owners = new SimOwners()
  w.released = afterRelease
  w.owners.claim('holder', PHONE)
  told = []
  saved = undefined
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
