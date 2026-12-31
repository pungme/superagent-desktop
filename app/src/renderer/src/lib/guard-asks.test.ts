import { describe, expect, it } from 'vitest'
import { withWaiting } from './guard-asks'

const a = (requestId: string, over: { preview?: string; expiresAt?: number } = {}): { requestId: string; preview?: string; expiresAt?: number } => ({ requestId, ...over })
const none = new Set<string>()

describe('a window loaded anew', () => {
  it('gets what waits, whole, ahead of what came meanwhile', () => {
    const key = a('gate-1', { preview: 'the whole command', expiresAt: 100 })
    expect(withWaiting([a('gate-2')], [key], none, 50)).toEqual([key, a('gate-2')])
  })
  it('one settled while the list was on its way does not come back', () => {
    expect(withWaiting([], [a('gate-1'), a('gate-2')], new Set(['gate-1']), 0)).toEqual([a('gate-2')])
  })
  it('one that came by both ways is there once, as the event had it', () => {
    const now = [a('gate-1', { preview: 'event' })]
    expect(withWaiting(now, [a('gate-1', { preview: 'list' })], none, 0)).toBe(now)
  })
  it('one whose time is up is left out', () => {
    expect(withWaiting([], [a('gate-1', { expiresAt: 100 })], none, 100)).toEqual([])
  })
})
