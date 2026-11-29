import { describe, it, expect } from 'vitest'
import {
  CLEANUP_EVERY_MS,
  CLEANUP_IDLE_MS,
  cleanupMode,
  insideSandbox,
  scanDecision,
  sizeCommand
} from './conductor-cleanup'

describe('cleanupMode: never against real folders from a test', () => {
  it('is on for the person’s own app', () => {
    expect(cleanupMode({ HOME: '/Users/x', PATH: '/bin' }, true).mode).toBe('on')
    expect(cleanupMode({ NODE_ENV: 'production' }, false).mode).toBe('on')
  })
  it('is off with COVE_PERF_DATA, whatever else is set', () => {
    expect(cleanupMode({ COVE_PERF_DATA: '/x' }, false).mode).toBe('off')
    expect(cleanupMode({ COVE_PERF_DATA: '/x', COVE_E2E_CLEANUP: '1' }, false).mode).toBe('off')
    expect(cleanupMode({ COVE_PERF_DATA: '/x' }, true).mode).toBe('off')
  })
  it('is off with any test or e2e flag', () => {
    for (const env of [
      { COVE_USER_DATA: '/tmp/d' },
      { COVE_E2E_PROJECT: '/tmp/p' },
      { COVE_E2E_QUIET: '1' },
      { COVE_E2E_LOAD: '/tmp/l' },
      { VITEST: 'true' },
      { NODE_ENV: 'test' },
      { CLAUDE_LIVE: '1' },
      // the real-data specs set exactly these
      { COVE_USER_DATA: '/copy', COVE_E2E_CLAUDE_BIN: '/fake/claude', NODE_ENV: 'production' }
    ])
      expect(cleanupMode(env, false).mode, JSON.stringify(env)).toBe('off')
  })
  it('an empty flag does not count', () => {
    expect(cleanupMode({ COVE_USER_DATA: '' }, false).mode).toBe('on')
  })
  it('the cleanup’s own e2e is a sandbox, never in a packaged build', () => {
    expect(cleanupMode({ COVE_E2E_CLEANUP: '1', COVE_USER_DATA: '/tmp/d' }, false).mode).toBe(
      'sandbox'
    )
    expect(cleanupMode({ COVE_E2E_CLEANUP: '1' }, true).mode).toBe('off')
  })
})

describe('insideSandbox', () => {
  const tmps = ['/private/var/folders/ab/T', '/tmp', '/private/tmp']
  it('allows only paths under a temp root', () => {
    expect(insideSandbox('/private/var/folders/ab/T/cove-clean-proj-1/.worktrees/a', tmps)).toBe(
      true
    )
    expect(insideSandbox('/tmp/x', tmps)).toBe(true)
    expect(insideSandbox('/Users/p/HOBBY/wepush/.worktrees/wt-1', tmps)).toBe(false)
    expect(insideSandbox('/tmpfoo/x', tmps)).toBe(false)
    expect(insideSandbox('/tmp', tmps)).toBe(false)
    expect(insideSandbox('/x', ['/'])).toBe(false)
  })
})

describe('scanDecision: rarely, idle, not busy', () => {
  const now = 10 * CLEANUP_EVERY_MS
  const calm = { now, lastRun: null, idleMs: CLEANUP_IDLE_MS, load1: 4, cores: 18, heavyJobs: 0 }
  it('runs when due, idle and calm', () => {
    expect(scanDecision(calm)).toBe('run')
    expect(scanDecision({ ...calm, lastRun: now - CLEANUP_EVERY_MS })).toBe('run')
  })
  it('at most once a day', () => {
    expect(scanDecision({ ...calm, lastRun: now - CLEANUP_EVERY_MS + 1 })).toBe('not-due')
    expect(scanDecision({ ...calm, lastRun: now - 60_000 })).toBe('not-due')
  })
  it('is skipped when the load is high', () => {
    expect(scanDecision({ ...calm, load1: 135 })).toBe('busy')
    expect(scanDecision({ ...calm, load1: 27.1 })).toBe('busy')
    expect(scanDecision({ ...calm, load1: 27 })).toBe('run')
  })
  it('is skipped while a heavy job (e2e, build, xcodebuild) runs', () => {
    expect(scanDecision({ ...calm, heavyJobs: 1 })).toBe('busy')
  })
  it('waits while someone uses the Mac', () => {
    expect(scanDecision({ ...calm, idleMs: 5_000 })).toBe('in-use')
  })
})

describe('sizeCommand: never du over a whole worktree', () => {
  it('runs du at the lowest priority and skips the heavy folders', () => {
    const { cmd, args } = sizeCommand('/p/.worktrees/wt-1')
    expect(cmd).toBe('/usr/bin/nice')
    expect(args.slice(0, 3)).toEqual(['-n', '19', '/usr/bin/du'])
    for (const d of ['node_modules', '.git', 'build', 'dist', 'DerivedData', 'Pods'])
      expect(args.join(' ')).toContain(`-I ${d}`)
    expect(args[args.length - 1]).toBe('/p/.worktrees/wt-1')
  })
})
