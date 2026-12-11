import { describe, expect, it } from 'vitest'
import { composerDisabled } from './composer-lock'

const base = { ready: false, suspended: false, restarting: false, wasReady: false }

describe('composerDisabled', () => {
  it('is disabled only while the first agent is starting', () => {
    expect(composerDisabled(base)).toBe(true)
  })
  it('is enabled when ready, suspended or restarting', () => {
    expect(composerDisabled({ ...base, ready: true })).toBe(false)
    expect(composerDisabled({ ...base, suspended: true })).toBe(false)
    expect(composerDisabled({ ...base, restarting: true })).toBe(false)
  })
  it('stays enabled after the agent exits or is respawned (focus must not be dropped)', () => {
    expect(composerDisabled({ ...base, wasReady: true })).toBe(false)
  })
})
