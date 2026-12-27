import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  startPairing,
  cancelPairing,
  decidePairing,
  offerPairing,
  pendingPairing,
  state,
  PAIRING_TTL_MS
} from './pairing'

vi.mock('./identity', () => ({
  machineId: () => 'cd'.repeat(32),
  prettyHostname: () => 'Test Mac'
}))

const relay = 'wss://relay.invalid'

afterEach(() => {
  cancelPairing()
  vi.useRealTimers()
})

describe('pairing lifecycle', () => {
  // The bug this guards: showing the code again rotated the secret, so a link
  // copied a moment earlier no longer matched the code on screen, and the
  // phone that opened it was dropped by a Mac that no longer held its key.
  it('returns the same code and link while a pairing is still live', () => {
    const first = startPairing(relay)
    const second = startPairing(relay)
    expect(second.code).toBe(first.code)
    expect(second.payload.k).toBe(first.payload.k)
    expect(second.expiresAt).toBe(first.expiresAt)
  })

  it('issues a new one after an explicit cancel', () => {
    const first = startPairing(relay)
    cancelPairing()
    const second = startPairing(relay)
    expect(second.payload.k).not.toBe(first.payload.k)
  })

  it('issues a new one once the old has expired', () => {
    vi.useFakeTimers()
    const first = startPairing(relay)
    vi.advanceTimersByTime(PAIRING_TTL_MS + 1000)
    expect(pendingPairing()).toBeNull()
    const second = startPairing(relay)
    expect(second.payload.k).not.toBe(first.payload.k)
  })
})

describe('who gets accepted', () => {
  const phone = (id: string): { id: string; name: string; model: string } => ({
    id,
    name: 'iPhone',
    model: 'iPhone17,1'
  })

  it('one phone: Accept pairs it, once', () => {
    startPairing(relay)
    const a = vi.fn()
    offerPairing(phone('a'), a)
    expect(state().request?.device.id).toBe('a')
    decidePairing(true)
    decidePairing(true)
    expect(a.mock.calls).toEqual([[true]])
  })

  // Both show the same six digits (they come from the one QR), and the second used to replace the
  // first on screen without a word: the click meant for one could approve the other.
  it('a second, different phone on the same code: neither is paired, and the screen says so', () => {
    const first = startPairing(relay)
    const a = vi.fn()
    const b = vi.fn()
    offerPairing(phone('a'), a)
    offerPairing(phone('b'), b)
    decidePairing(true)
    expect(a.mock.calls).toEqual([[false]])
    expect(b.mock.calls).toEqual([[false]])
    expect(state()).toEqual({ open: false, conflict: true })
    expect(startPairing(relay).payload.k).not.toBe(first.payload.k)
    expect(state().conflict).toBeUndefined()
  })

  it('the same phone asking again is not a second phone', () => {
    startPairing(relay)
    const again = vi.fn()
    offerPairing(phone('a'), vi.fn())
    offerPairing(phone('a'), again)
    decidePairing(true)
    expect(again.mock.calls).toEqual([[true]])
  })

  it('a phone that left before the click cannot be accepted, and another can then ask', () => {
    startPairing(relay)
    const a = vi.fn()
    const b = vi.fn()
    const withdraw = offerPairing(phone('a'), a)
    withdraw()
    expect(state().request).toBeUndefined()
    decidePairing(true)
    expect(a).not.toHaveBeenCalled()
    offerPairing(phone('b'), b)
    withdraw()
    decidePairing(true)
    expect(b.mock.calls).toEqual([[true]])
  })
})
