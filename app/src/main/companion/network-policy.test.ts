import { describe, expect, it } from 'vitest'
import { companionNetworkAllowed, isolatedCompanion, localRelay } from './network-policy'

describe('test-copy companion isolation', () => {
  it('leaves normal development and the packaged app unchanged', () => {
    expect(companionNetworkAllowed(false, {})).toBe(true)
    for (const key of [
      'COVE_USER_DATA',
      'COVE_PERF_DATA',
      'VITEST',
      'JEST_WORKER_ID',
      'TEST_WORKER_INDEX'
    ]) {
      expect(isolatedCompanion(true, { [key]: '1' })).toBe(false)
      expect(companionNetworkAllowed(true, { [key]: '1' })).toBe(true)
    }
    expect(companionNetworkAllowed(true, { COVE_E2E_QUIET: '1' })).toBe(false)
  })
  for (const key of [
    'COVE_USER_DATA',
    'COVE_PERF_DATA',
    'COVE_E2E_QUIET',
    'VITEST',
    'JEST_WORKER_ID',
    'TEST_WORKER_INDEX',
    'TEST_PARALLEL_INDEX',
    'COVE_E2E_PROJECT'
  ]) {
    it(`blocks ${key} without both explicit opt-in and a loopback relay`, () => {
      for (const quiet of key === 'COVE_E2E_QUIET' ? ['0', '1'] : [undefined, '0', '1']) {
        const env = { [key]: '0', COVE_E2E_QUIET: quiet }
        expect(companionNetworkAllowed(false, env)).toBe(false)
        expect(companionNetworkAllowed(false, { ...env, COVE_E2E_RELAY: '1' })).toBe(false)
        expect(
          companionNetworkAllowed(false, { ...env, COVE_RELAY_URL: 'ws://127.0.0.1:1234' })
        ).toBe(false)
        expect(
          companionNetworkAllowed(false, {
            ...env,
            COVE_E2E_RELAY: '1',
            COVE_RELAY_URL: 'wss://relay.example.com'
          })
        ).toBe(false)
        expect(
          companionNetworkAllowed(false, {
            ...env,
            COVE_E2E_RELAY: '1',
            COVE_RELAY_URL: 'ws://127.0.0.1:1234'
          })
        ).toBe(true)
      }
    })
  }
  it('recognizes test mode and refuses bare opt-in', () => {
    expect(companionNetworkAllowed(false, { NODE_ENV: 'test' })).toBe(false)
    expect(companionNetworkAllowed(false, { COVE_E2E_RELAY: '1' })).toBe(false)
  })
  it('accepts only loopback websocket URLs', () => {
    for (const url of ['ws://127.0.0.1:1234', 'ws://localhost:1234', 'wss://[::1]:1234'])
      expect(localRelay(url)).toBe(true)
    for (const url of [
      undefined,
      '',
      'bad',
      'https://localhost',
      'ws://localhost.evil.test',
      'ws://192.168.1.1',
      'ws://0.0.0.0',
      'ws://user@localhost'
    ])
      expect(localRelay(url)).toBe(false)
  })
})
