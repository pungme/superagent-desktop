import { describe, it, expect } from 'vitest'
import {
  parsePsRows,
  runsOwnShell,
  sleepAfterMs,
  sleepingHint,
  sleepLabel,
  sleepMinutes,
  sleepVerdict,
  windowSleepMs,
  type SleepFacts
} from './agent-sleep'

const MIN = 60_000
const idle = (over: Partial<SleepFacts> = {}): SleepFacts => ({
  generating: false,
  background: 0,
  approval: false,
  slot: false,
  waitsOnLoad: false,
  shown: false,
  resuming: false,
  lastActivity: 0,
  ...over
})

describe('the sleep setting', () => {
  it('defaults to 10 minutes, keeps Never, ignores junk', () => {
    expect(sleepMinutes(null)).toBe(10)
    expect(sleepMinutes('')).toBe(10)
    expect(sleepMinutes('abc')).toBe(10)
    expect(sleepMinutes('-3')).toBe(10)
    expect(sleepMinutes('0')).toBe(0)
    expect(sleepMinutes('30')).toBe(30)
    expect(sleepAfterMs(null)).toBe(10 * MIN)
    expect(sleepAfterMs('0')).toBeNull()
  })
  it("a window's off-screen chat sleeps after 2 minutes at most, sooner if asked, never if Never", () => {
    expect(windowSleepMs(null)).toBe(2 * MIN)
    expect(windowSleepMs('60')).toBe(2 * MIN)
    expect(windowSleepMs('1')).toBe(1 * MIN)
    expect(windowSleepMs('0')).toBeNull()
  })
  it('says the time in words', () => {
    expect(sleepLabel(10)).toBe('10 minutes')
    expect(sleepLabel(60)).toBe('1 hour')
    expect(sleepLabel(0)).toBe('Never')
  })
})

describe('when an agent goes to sleep', () => {
  it('sleeps once idle for the set time, not before', () => {
    expect(sleepVerdict(idle(), 9 * MIN, 10 * MIN)).toEqual({
      sleep: false,
      why: 'active recently'
    })
    expect(sleepVerdict(idle(), 10 * MIN, 10 * MIN)).toEqual({ sleep: true })
  })
  it('never while it works, waits on the person, a build slot or the load, or is on screen', () => {
    const late = 60 * MIN
    const keep = (f: Partial<SleepFacts>): string | undefined => {
      const v = sleepVerdict(idle(f), late, 10 * MIN)
      return v.sleep ? undefined : v.why
    }
    expect(keep({ generating: true })).toBe('working')
    expect(keep({ approval: true })).toBe('a permission request is open')
    expect(keep({ background: 1 })).toBe('background work running')
    expect(keep({ slot: true })).toBe('on a build slot')
    expect(keep({ waitsOnLoad: true })).toBe('waiting on the load')
    expect(keep({ shown: true })).toBe('open on screen')
    expect(keep({ resuming: true })).toBe('being resumed')
  })
  it('never when the setting is Never', () => {
    expect(sleepVerdict(idle(), 10_000 * MIN, null).sleep).toBe(false)
  })
})

describe('the card hint', () => {
  const base = { live: false, resumable: true, closed: false, state: 'done' }
  it('shows on a Done, Waiting, Later or Needs-you agent with no process and a conversation', () => {
    for (const state of ['done', 'waiting', 'later', 'ready', 'needs-you', 'idle'])
      expect(sleepingHint({ ...base, state })).toBe(true)
  })
  it('never on a live, working, closed or never-started agent', () => {
    expect(sleepingHint({ ...base, live: true })).toBe(false)
    expect(sleepingHint({ ...base, state: 'working' })).toBe(false)
    expect(sleepingHint({ ...base, closed: true })).toBe(false)
    expect(sleepingHint({ ...base, resumable: false })).toBe(false)
  })
})

describe("an agent's own shell commands keep it awake", () => {
  // Shapes from this Mac's `ps` on 2026-12-01 (paths shortened).
  const PS = [
    '21001 68469 /Users/me/.local/bin/claude -p --output-format stream-json',
    "87629 21001 /bin/zsh -c source /Users/me/.claude/shell-snapshots/snapshot-zsh-1796119226331-xwsizf.sh 2>/dev/null || true && eval 'while true; do sleep 30; done'",
    '20934 87629 sleep 30',
    '58233 68469 /Users/me/.local/bin/claude -p --output-format stream-json',
    '58300 58233 node /Users/me/mcp/server.js',
    '27484 58233 (zsh)',
    '33647 68469 /Users/me/.local/bin/claude -p',
    '27414 33647 /bin/zsh -c source /Users/me/Library/Application Support/SuperAgent/claude-accounts/claude-a8/shell-snapshots/snapshot-zsh-1.sh && xcodebuild build-for-testing',
    '27415 27414 /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild build-for-testing'
  ].join('\n')
  const rows = parsePsRows(PS)
  it('reads ps rows', () => {
    expect(rows).toHaveLength(9)
    expect(rows[2]).toEqual({ pid: 20934, ppid: 87629, args: 'sleep 30' })
  })
  it('a watch loop or a build in a shell of its own counts, on any account', () => {
    expect(runsOwnShell(rows, [21001])).toBe(true)
    expect(runsOwnShell(rows, [33647])).toBe(true)
  })
  it('an MCP server or an exiting shell does not', () => {
    expect(runsOwnShell(rows, [58233])).toBe(false)
  })
  it('nothing under a process that is gone', () => {
    expect(runsOwnShell(rows, [99999])).toBe(false)
    expect(runsOwnShell(rows, [])).toBe(false)
  })
})
