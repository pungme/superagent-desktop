import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sent: Array<[string, unknown]> = []
vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [
      { isDestroyed: () => false, webContents: { send: (c: string, p: unknown) => sent.push([c, p]) } }
    ]
  }
}))

import { broadcastToWindows, changedGapMs, conductorChangedStamp } from './util'

describe('conductor:changed is coalesced', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-13T12:00:00Z'))
    sent.length = 0
  })
  afterEach(() => vi.useRealTimers())

  it('sends the first at once and a burst as one trailing event per workspace', () => {
    const stamp = conductorChangedStamp()
    for (let i = 0; i < 20; i++) broadcastToWindows('conductor:changed', { workspaceId: 'a' })
    broadcastToWindows('conductor:changed', { workspaceId: 'b' })
    expect(sent.filter(([, p]) => (p as { workspaceId: string }).workspaceId === 'a')).toHaveLength(1)
    expect(sent.filter(([, p]) => (p as { workspaceId: string }).workspaceId === 'b')).toHaveLength(1)
    vi.advanceTimersByTime(1000)
    expect(sent.filter(([, p]) => (p as { workspaceId: string }).workspaceId === 'a')).toHaveLength(2)
    expect(conductorChangedStamp()).toBe(stamp + 21)
  })

  it('makes a burst of projects:changed one, but never holds back an activate', () => {
    vi.advanceTimersByTime(5000)
    sent.length = 0
    for (let i = 0; i < 10; i++) broadcastToWindows('projects:changed', {})
    expect(sent).toHaveLength(1)
    vi.advanceTimersByTime(1000)
    expect(sent).toHaveLength(2)
    broadcastToWindows('projects:changed', { activate: 'x' })
    broadcastToWindows('projects:changed', { activate: 'y' })
    expect(sent).toHaveLength(4)
  })

  it('leaves other channels alone', () => {
    broadcastToWindows('other:channel', {})
    broadcastToWindows('other:channel', {})
    expect(sent).toHaveLength(2)
  })
})

describe('the gap between conductor:changed grows with what a read costs', () => {
  it('400 ms when reads are cheap, six times the read when they are not, never over 3 s', () => {
    expect(changedGapMs(10)).toBe(400)
    expect(changedGapMs(100)).toBe(600)
    expect(changedGapMs(250)).toBe(1500)
    expect(changedGapMs(5000)).toBe(3000)
  })
})
