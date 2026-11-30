import { describe, expect, it } from 'vitest'
import {
  MAX_BOOTED,
  idleSimulator,
  roomForBoot,
  simulatorsNamedByCommands,
  simulatorsOfChat,
  type BootContext
} from './sim-idle'

const A = 'AAAAAAAA-0000-0000-0000-000000000001'
const B = 'BBBBBBBB-0000-0000-0000-000000000002'
const C = 'CCCCCCCC-0000-0000-0000-000000000003'
const MINE = 'DDDDDDDD-0000-0000-0000-000000000004'
const NEW = 'EEEEEEEE-0000-0000-0000-000000000005'

const owners: Record<string, string> = { [A]: 'chat-a', [B]: 'chat-b', [C]: 'chat-c' }
const ctx = (over: Partial<BootContext> = {}): BootContext => ({
  booted: [A, B],
  ownerOf: (u) => owners[u] ?? null,
  baseline: new Set([MINE, A, B, C]),
  mirroring: () => false,
  generating: () => false,
  lastUsed: (u) => ({ [A]: 300, [B]: 100, [C]: 200, [MINE]: 0 })[u] ?? 0,
  // the mechanics are tested with room for two; the default cap itself is one (below)
  max: 2,
  ...over
})

describe('roomForBoot', () => {
  it('boots freely under the cap', () => {
    expect(roomForBoot(ctx({ booted: [A] }), C)).toEqual({ shutDown: [], over: false })
  })
  it('does nothing for a device that is already booted', () => {
    expect(roomForBoot(ctx(), A)).toEqual({ shutDown: [], over: false })
  })
  it('shuts down the least recently used idle one first', () => {
    expect(roomForBoot(ctx(), C)).toEqual({ shutDown: [B], over: false })
  })
  it('skips one whose agent is working, one on screen, and one a command still uses', () => {
    expect(roomForBoot(ctx({ generating: (id) => id === 'chat-b' }), C).shutDown).toEqual([A])
    expect(roomForBoot(ctx({ mirroring: (u) => u === B }), C).shutDown).toEqual([A])
    expect(roomForBoot(ctx({ inUse: new Set([B]) }), C).shutDown).toEqual([A])
  })
  it('never the person’s own, and boots anyway (over) when nothing can go', () => {
    const c = ctx({ booted: [MINE, A], generating: (id) => id === 'chat-a' })
    expect(roomForBoot(c, C)).toEqual({ shutDown: [], over: true })
  })
  it('never one nobody owns, even one booted after the first look (the person may have started it)', () => {
    const c = ctx({ booted: [MINE, NEW], lastUsed: () => 0 })
    expect(roomForBoot(c, C)).toEqual({ shutDown: [], over: true })
  })
  it('another agent between two turns keeps its simulator until it has left it alone for 3 minutes', () => {
    const now = 10 * 60_000
    const recent = ctx({ now, lastUsed: () => now - 60_000, selfChat: 'chat-c' })
    expect(roomForBoot(recent, C)).toEqual({ shutDown: [], over: true })
    const old = ctx({
      now,
      lastUsed: (u) => (u === B ? now - 4 * 60_000 : now - 60_000),
      selfChat: 'chat-c'
    })
    expect(roomForBoot(old, C)).toEqual({ shutDown: [B], over: false })
    // its own simulator the booting conversation may swap at once
    const own = ctx({ now, lastUsed: () => now, selfChat: 'chat-a' })
    expect(roomForBoot(own, C).shutDown).toEqual([A])
  })
  it('the default is one simulator booted at a time, across all agents', () => {
    expect(MAX_BOOTED).toBe(1)
    const { max: _m, ...noMax } = ctx({ booted: [A] })
    void _m
    expect(roomForBoot(noMax, C)).toEqual({ shutDown: [A], over: false })
  })
  it('makes room for more than one when the cap is lower', () => {
    expect(roomForBoot(ctx({ max: 1 }), C)).toEqual({ shutDown: [B, A], over: false })
  })
})

describe('idleSimulator', () => {
  it('is idle only when ours, unwatched, unnamed by a command and its agent is between turns', () => {
    expect(idleSimulator(ctx(), A)).toBe(true)
    expect(idleSimulator(ctx({ generating: () => true }), A)).toBe(false)
    expect(idleSimulator(ctx(), MINE)).toBe(false)
  })
})

describe('simulatorsOfChat', () => {
  it('a closed conversation’s booted simulators, not one a pane shows', () => {
    const c = { ...owners, [C]: 'chat-a' }
    expect(
      simulatorsOfChat(
        'chat-a',
        [A, B, C],
        (u) => c[u] ?? null,
        () => false
      )
    ).toEqual([A, C])
    expect(
      simulatorsOfChat(
        'chat-a',
        [A, B, C],
        (u) => c[u] ?? null,
        (u) => u === C
      )
    ).toEqual([A])
  })
})

describe('simulatorsNamedByCommands', () => {
  it('counts a test run, not the simulator’s own processes', () => {
    const lines = [
      `/Applications/Xcode.app/.../xcodebuild test -scheme App -destination id=${A.toLowerCase()}`,
      `/Library/Developer/CoreSimulator/Devices/${B}/data/Containers/Bundle/Application/x/App.app/App`,
      `launchd_sim /Users/me/Library/Developer/CoreSimulator/Devices/${C}/data/var/run/launchd_bootstrap.plist`,
      `xcrun simctl launch ${C} com.example.app`
    ]
    expect([...simulatorsNamedByCommands(lines, [A, B, C])].sort()).toEqual([A, C])
  })
})

describe('usedByAnyone', () => {
  it('a shared simulator is in use while any conversation on it works, not only its owner', async () => {
    const { usedByAnyone } = await import('./sim-idle')
    expect(usedByAnyone(['owner', 'sharer'], (c) => c === 'sharer')).toBe(true)
    expect(usedByAnyone(['owner', 'sharer'], () => false)).toBe(false)
    expect(usedByAnyone([], () => true)).toBe(false)
  })
})
