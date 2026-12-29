import { expect, it, vi } from 'vitest'
import { companionNetworkAllowed } from './network-policy'
const h = vi.hoisted(() => ({ socket: vi.fn(), identity: vi.fn() }))
vi.mock('ws', () => ({
  default: class {
    constructor() {
      h.socket()
    }
  }
}))
vi.mock('./identity', () => ({ machineId: h.identity, signNonce: vi.fn() }))
vi.mock('./conn-log', () => ({ connLog: vi.fn() }))
vi.mock('./suspend-watch', () => ({ watchForSuspend: () => () => {} }))
import { RelayClient } from './relay-client'

it('never loads identity or opens a socket through start, restart or kick in a copied run', () => {
  const relay = new RelayClient(() => companionNetworkAllowed(false, { COVE_USER_DATA: '/copy' }))
  try {
    relay.start('wss://relay.invalid')
    relay.kick()
    relay.kick(true)
    relay.restart('wss://relay.invalid')
    expect(relay.push({ token: 'test' })).toBe(false)
    expect(relay.state).toBe('offline')
    expect(h.identity).not.toHaveBeenCalled()
    expect(h.socket).not.toHaveBeenCalled()
  } finally {
    relay.stop()
  }
})
