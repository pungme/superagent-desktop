import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * Which simulator a conversation drives.
 *
 * The target used to be global — one booted device was everyone's, two booted
 * devices was an error for everyone — so a second conversation could not use a
 * second simulator, and two sharing one installed over each other unaware. The
 * per-chat map existed for phone mirroring; simTarget just never read it.
 */
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/sa-sim-test', on: () => undefined },
  ipcMain: { handle: () => undefined, on: () => undefined },
  BrowserWindow: { getAllWindows: () => [] },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  systemPreferences: {},
  shell: {}
}))
vi.mock('./browser', () => ({ agentIsDriving: () => false }))
// The pool's devices are the ones Superagent created (sim-pool.ts); a test says which.
const made = vi.hoisted(() => new Set<string>())
vi.mock('./sim-created', () => ({
  createdSims: () => made,
  noteCreated: (u: string) => made.add(u.toUpperCase()),
  stockNames: () => new Set<string>(),
  forgetCreated: () => undefined
}))

const {
  simTarget,
  noteSimulatorOpen,
  noteSimulatorClosed,
  noteSimulatorClosedForChat,
  chatHoldingSimulator,
  chooseSimulator,
  chatAheadOnSimulator,
  allowSharedSimulator,
  simOwners
} = await import('./simulator')

/** Owners outlive a closed device by design; tests start from nobody owning anything. */
const noOwners = (): void => {
  for (const [udid] of simOwners.entries()) simOwners.forgetDevice(udid)
}

const A = 'chat-a'
const B = 'chat-b'
const IPHONE = 'UDID-IPHONE-17'
const IPAD = 'UDID-IPAD-PRO'

describe('the simulator a conversation drives', () => {
  beforeEach(() => {
    noteSimulatorClosed(IPHONE)
    noteSimulatorClosed(IPAD)
    noOwners()
  })

  /** Nothing chosen: fall back to whatever simctl would pick. */
  it('has no opinion before a conversation opens one', () => {
    expect(simTarget(A)).toBe('booted')
    expect(simTarget(null)).toBe('booted')
  })

  it('drives the device that conversation opened', () => {
    noteSimulatorOpen(A, IPHONE)
    expect(simTarget(A)).toBe(IPHONE)
  })

  /**
   * The window's ✕ closes one chat's pane, not every chat showing that device —
   * and not the device's ownership: the agent may still be driving it from its
   * shell (2026-10-22).
   */
  it("closing one chat's pane leaves another chat's pane, and the owner, alone", () => {
    noteSimulatorOpen(A, IPHONE)
    noteSimulatorOpen(B, IPHONE)
    noteSimulatorClosedForChat(A)
    expect(simTarget(A)).toBe(IPHONE)
    expect(simTarget(B)).toBe(IPHONE)
    expect(chatAheadOnSimulator(IPHONE, B)).toBe(A)
  })

  /** The whole point: two conversations, two devices, at the same time. */
  it('gives two conversations two different devices', () => {
    noteSimulatorOpen(A, IPHONE)
    noteSimulatorOpen(B, IPAD)
    expect(simTarget(A)).toBe(IPHONE)
    expect(simTarget(B)).toBe(IPAD)
  })

  /** Before the fix this was the failure: A's choice became B's target. */
  it('does not hand one conversation the other conversation device', () => {
    noteSimulatorOpen(A, IPHONE)
    expect(simTarget(B)).not.toBe(IPHONE)
    expect(simTarget(B)).toBe('booted')
  })

  it('follows a conversation that switches device', () => {
    noteSimulatorOpen(A, IPHONE)
    noteSimulatorOpen(A, IPAD)
    expect(simTarget(A)).toBe(IPAD)
  })

  /**
   * A device shutting down is not its conversation letting go: test runs reboot
   * it constantly, and each reboot handed it to the next conversation to ask.
   */
  it('keeps it through a shutdown, and nobody else gets it meanwhile', () => {
    noteSimulatorOpen(A, IPHONE)
    noteSimulatorClosed(IPHONE)
    expect(simTarget(A)).toBe(IPHONE)
    expect(chatHoldingSimulator(IPHONE, B)).toBe(A)
  })
})

describe('knowing who else is on a device', () => {
  beforeEach(() => {
    noteSimulatorClosed(IPHONE)
    noteSimulatorClosed(IPAD)
    noOwners()
  })

  it('names the other conversation holding it', () => {
    noteSimulatorOpen(A, IPHONE)
    expect(chatHoldingSimulator(IPHONE, B)).toBe(A)
  })

  /** Asking about your own device must not report you as a stranger on it. */
  it('does not report you as a conflict with yourself', () => {
    noteSimulatorOpen(A, IPHONE)
    expect(chatHoldingSimulator(IPHONE, A)).toBeNull()
  })

  it('is silent about a device nobody has', () => {
    expect(chatHoldingSimulator(IPAD, A)).toBeNull()
  })
})

describe('giving each conversation a simulator of its own', () => {
  const RT = 'com.apple.CoreSimulator.SimRuntime.iOS-26-0'
  const E17 = 'com.apple.CoreSimulator.SimDeviceType.iPhone-17e'
  const dev = (udid: string, name: string, state: string, type = E17) => ({
    udid,
    name,
    state,
    runtime: RT,
    deviceTypeIdentifier: type
  })
  const TWIN = 'UDID-IPHONE-17-B'
  const C = 'chat-c'
  beforeEach(() => {
    for (const u of [IPHONE, IPAD, TWIN]) noteSimulatorClosed(u)
    noOwners()
    made.clear()
    made.add(TWIN.toUpperCase())
  })

  it('takes the booted device when nobody has it', () => {
    const got = chooseSimulator(A, [dev(IPHONE, 'iPhone 17e', 'Booted')])
    expect(got).toEqual({ use: expect.objectContaining({ udid: IPHONE }) })
  })

  it('keeps the device it already has', () => {
    noteSimulatorOpen(A, IPHONE)
    noteSimulatorOpen(B, TWIN)
    const all = [dev(IPHONE, 'iPhone 17e', 'Booted'), dev(TWIN, 'iPhone 17e (2)', 'Booted')]
    expect(chooseSimulator(A, all)).toEqual({ use: expect.objectContaining({ udid: IPHONE }) })
    expect(chooseSimulator(B, all)).toEqual({ use: expect.objectContaining({ udid: TWIN }) })
  })

  /** The bug: the second conversation adopted the one booted device. */
  it('does not hand a second conversation the device the first is on', () => {
    noteSimulatorOpen(A, IPHONE)
    const got = chooseSimulator(B, [
      dev(IPHONE, 'iPhone 17e', 'Booted'),
      dev(TWIN, 'Superagent iPhone', 'Shutdown'),
      dev(IPAD, 'iPad Pro', 'Shutdown', 'ipad')
    ])
    // The pool's iPhone, not the iPad and not the taken one.
    expect(got).toEqual({
      use: expect.objectContaining({ udid: TWIN }),
      insteadOf: expect.objectContaining({ udid: IPHONE })
    })
  })

  it('creates the pool’s iPhone (once) when there is none', () => {
    made.clear()
    noteSimulatorOpen(A, IPHONE)
    const got = chooseSimulator(B, [dev(IPHONE, 'iPhone 17e', 'Booted')])
    expect(got).toEqual({
      create: { name: 'iPhone 17', deviceType: E17, runtime: RT },
      insteadOf: expect.objectContaining({ udid: IPHONE })
    })
  })

  it('never makes a second pool iPhone: a third conversation waits', () => {
    noteSimulatorOpen(A, IPHONE)
    noteSimulatorOpen(B, TWIN)
    const got = chooseSimulator(C, [
      dev(IPHONE, 'iPhone 17e', 'Booted'),
      dev(TWIN, 'Superagent iPhone', 'Booted')
    ])
    expect(got).toMatchObject({ busy: { udid: TWIN } })
  })

  /** A pane shows whatever is booted, which can put B on A's device. */
  it('moves a conversation off a device another one had first', () => {
    noteSimulatorOpen(A, IPHONE)
    noteSimulatorOpen(B, IPHONE)
    expect(chatAheadOnSimulator(IPHONE, A)).toBeNull()
    expect(chatAheadOnSimulator(IPHONE, B)).toBe(A)
    const all = [dev(IPHONE, 'iPhone 17e', 'Booted'), dev(TWIN, 'Superagent iPhone', 'Shutdown')]
    expect(chooseSimulator(A, all)).toEqual({ use: expect.objectContaining({ udid: IPHONE }) })
    expect(chooseSimulator(B, all)).toMatchObject({ use: { udid: TWIN } })
  })

  it('asked for a taken device, gives its twin; asked for a free one, gives that', () => {
    noteSimulatorOpen(A, IPHONE)
    const all = [
      dev(IPHONE, 'iPhone 17e', 'Booted'),
      dev(TWIN, 'Superagent iPhone', 'Shutdown'),
      dev(IPAD, 'iPad Pro', 'Shutdown', 'ipad')
    ]
    expect(chooseSimulator(B, all, { like: IPHONE })).toMatchObject({ use: { udid: TWIN } })
    expect(chooseSimulator(B, all, { like: IPAD })).toEqual({
      use: expect.objectContaining({ udid: IPAD })
    })
  })

  it('shares only when told to', () => {
    noteSimulatorOpen(A, IPHONE)
    noteSimulatorOpen(B, IPHONE)
    allowSharedSimulator(B)
    expect(chatAheadOnSimulator(IPHONE, B)).toBeNull()
    expect(chooseSimulator(B, [dev(IPHONE, 'iPhone 17e', 'Booted')])).toEqual({
      use: expect.objectContaining({ udid: IPHONE })
    })
  })

  /**
   * Several free devices of different kinds: stopping to ask was a dead end
   * agents hit again and again. It picks an iPhone, says which, and names the
   * others so the agent can move.
   */
  it('picks an iPhone among several free booted devices, and says what else there was', () => {
    const got = chooseSimulator(A, [
      dev(IPAD, 'iPad Pro', 'Booted', 'ipad'),
      dev(IPHONE, 'iPhone 17e', 'Booted')
    ])
    expect(got).toMatchObject({ use: { udid: IPHONE }, guessedOver: [{ udid: IPAD }] })
  })

  it('picks the iPad for an app that only runs on one', () => {
    const got = chooseSimulator(
      A,
      [dev(IPHONE, 'iPhone 17e', 'Booted'), dev(IPAD, 'iPad Pro', 'Booted', 'ipad')],
      { family: 'ipad' }
    )
    expect(got).toMatchObject({ use: { udid: IPAD } })
  })

  it('has nothing to offer when nothing is booted', () => {
    expect(chooseSimulator(A, [dev(IPHONE, 'iPhone 17e', 'Shutdown')])).toBeNull()
  })
})
