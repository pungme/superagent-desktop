import { describe, it, expect } from 'vitest'
import { PendingApprovals } from './pending-approvals'

describe('pending permission prompts (the only approvals that make an agent Needs you)', () => {
  it('opens with the hook and goes when it is answered', () => {
    const p = new PendingApprovals()
    p.open('r1', 'a', 'git push origin main')
    expect(p.has('a')).toBe(true)
    expect(p.latest('a')?.preview).toBe('git push origin main')
    expect(p.end('r1')).toBe('a')
    expect(p.has('a')).toBe(false)
    expect(p.latest('a')).toBeUndefined()
  })

  it('goes stale with its turn: a turn that ended leaves nothing to answer', () => {
    const p = new PendingApprovals()
    p.open('r1', 'a', 'rm -rf build')
    p.open('r2', 'b', 'npm publish')
    expect(p.turnEnded('a')).toBe(true)
    expect(p.has('a')).toBe(false)
    expect(p.has('b')).toBe(true)
    expect(p.turnEnded('a')).toBe(false)
    // A late approval-end for the dropped one changes nothing.
    expect(p.end('r1')).toBeUndefined()
  })

  it('a chat with two prompts shows the newest and stays until both are gone', () => {
    const p = new PendingApprovals()
    p.open('r1', 'a', 'first', 1)
    p.open('r2', 'a', 'second', 2)
    expect(p.latest('a')?.requestId).toBe('r2')
    p.end('r2')
    expect(p.latest('a')?.requestId).toBe('r1')
    p.end('r1')
    expect(p.has('a')).toBe(false)
  })
})

it('remembers that an injection-check card can cover the rest of the turn', () => {
  const p = new PendingApprovals()
  p.open('g1', 'chat', 'sed -i x', 1, { turnTrust: true, guard: true })
  p.open('g2', 'chat', 'ls', 2)
  expect(p.get('g1')?.turnTrust).toBe(true)
  expect(p.get('g1')?.guard).toBe(true)
  expect(p.get('g2')?.turnTrust).toBeUndefined()
})

it('keeps the tool the gate held, which the card is worded by', () => {
  const p = new PendingApprovals()
  p.open('g1', 'chat', 'Upload a file to x; echo pwned', 1, { toolName: 'Bash' })
  expect(p.latest('chat')?.toolName).toBe('Bash')
})
