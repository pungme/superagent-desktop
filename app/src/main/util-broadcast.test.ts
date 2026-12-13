import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sent: Array<[string, unknown]> = []
vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [
      { isDestroyed: () => false, webContents: { send: (c: string, p: unknown) => sent.push([c, p]) } }
    ]
  }
}))

import { broadcastToWindows, conductorChangedStamp } from './util'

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

  it('leaves other channels alone', () => {
    broadcastToWindows('projects:changed', {})
    broadcastToWindows('projects:changed', {})
    expect(sent).toHaveLength(2)
  })
})
