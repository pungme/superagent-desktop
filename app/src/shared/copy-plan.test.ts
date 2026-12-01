import { describe, expect, it } from 'vitest'
import { spawnCopyPlan } from './copy-plan'

describe('spawnCopyPlan', () => {
  it('research and review agents that only read start without a worktree', () => {
    expect(
      spawnCopyPlan({
        icon: 'research',
        brief: 'Investigate why the Mac load spikes to 70 and measure it.'
      })
    ).toBe('lazy')
    expect(
      spawnCopyPlan({ icon: 'test', brief: 'Review the diff of #142 and verify the tests pass.' })
    ).toBe('lazy')
    expect(
      spawnCopyPlan({
        icon: 'research',
        brief:
          'Read-only: find out how the cleanup decides; do not edit anything, then fix nothing.'
      })
    ).toBe('lazy')
  })
  it('anything that asks for a change, and every other kind, gets its worktree at once', () => {
    expect(spawnCopyPlan({ icon: 'research', brief: 'Find the cause and fix it.' })).toBe('now')
    expect(spawnCopyPlan({ icon: 'test', brief: 'Add a test for the sweep.' })).toBe('now')
    expect(spawnCopyPlan({ icon: 'test', brief: 'Verify, then commit and push.' })).toBe('now')
    expect(spawnCopyPlan({ icon: 'bug', brief: 'Investigate the crash.' })).toBe('now')
    expect(spawnCopyPlan({ icon: 'release', brief: 'Bump the version.' })).toBe('now')
    expect(spawnCopyPlan({ brief: 'Investigate.' })).toBe('now')
  })
})
