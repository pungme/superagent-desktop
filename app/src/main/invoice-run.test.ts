import { describe, expect, it, vi } from 'vitest'
import { Ended, endsWork, grant, grip, onRevoke, revoke, runOf } from './invoice-run'

describe('what the person started, and nothing else (R2)', () => {
  it('nothing may be done before a start, after its end, or beyond what was asked for', () => {
    expect(() => grip('a', 'table')).toThrow(/Nothing runs now/)
    const r = grant('a', 'chat', ['table'])
    expect(() => grip('a', 'table')).not.toThrow()
    expect(() => grip('a', 'draft')).toThrow(/Not in this job/)
    expect(() => grip('b', 'table')).toThrow(/Nothing runs now/)
    revoke('a', r)
    expect(() => grip('a', 'table')).toThrow(/Nothing runs now/)
  })
  it('a hold from an ended run stays dead, also when a new one has begun', () => {
    grant('a', 'chat', ['mail'])
    const old = grip('a', 'mail')
    grant('a', 'chat', ['mail'])
    expect(old.over).toBe(true)
    expect(() => old.check()).toThrow(Ended)
    expect(grip('a', 'mail').over).toBe(false)
  })
  it('a late end of one run does not take the next', () => {
    const one = grant('a', 'chat', ['mail'])
    const two = grant('a', 'chat', ['mail'])
    expect(revoke('a', one)).toBe(false)
    expect(runOf('a')).toBe(two)
  })
  it('what is waited for ends at once, and what comes too late is not used', async () => {
    grant('a', 'chat', ['sites'])
    const g = grip('a', 'sites')
    const never = g.wait(new Promise(() => {}))
    const late = g.wait(new Promise((go) => setTimeout(() => go('file'), 20)))
    revoke('a')
    await expect(never).rejects.toThrow(/Stopped/)
    await expect(late).rejects.toSatisfy(endsWork)
    expect(g.signal.aborted).toBe(true)
  })
  it('a call that is given up ends itself, not the run', async () => {
    grant('a', 'chat', ['sites'])
    const call = new AbortController()
    const g = grip('a', 'sites', call.signal)
    call.abort()
    expect(() => g.check()).toThrow(/Stopped/)
    expect(() => grip('a', 'sites')).not.toThrow()
  })
  it('tells the page to let go', () => {
    const heard = vi.fn()
    onRevoke(heard)
    const r = grant('c', 'chat', ['sites'])
    revoke('c')
    expect(heard).toHaveBeenCalledWith(r)
  })
})
