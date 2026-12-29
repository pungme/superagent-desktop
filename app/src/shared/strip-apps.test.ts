import { describe, expect, it } from 'vitest'
import { BUILTIN_APPS, readStripApps, withApp } from './strip-apps'

describe('app membership', () => {
  it('starts fresh installs empty and preserves the upgrade tools', () => {
    expect(readStripApps(null, false)).toEqual({ builtins: [], removed: [] })
    expect(readStripApps(null, true).builtins).toEqual(BUILTIN_APPS.map((b) => b.id))
    expect(readStripApps(null, true, true).builtins).not.toContain('builds')
  })
  it('survives onboarding and restart without re-adding removed tools', () => {
    const fresh = readStripApps(null, false)
    expect(readStripApps(JSON.stringify(fresh), true)).toEqual(fresh)
    const removed = withApp(readStripApps(null, true), 'files', false, true)
    expect(readStripApps(JSON.stringify(removed), true).builtins).not.toContain('files')
    expect(withApp(removed, 'files', true, true).builtins).toContain('files')
  })
  it('removes own apps only from membership and adds them back idempotently', () => {
    const original = readStripApps(null, true)
    const removed = withApp(withApp(original, 'saved-app', false, false), 'saved-app', false, false)
    expect(removed.removed).toEqual(['saved-app'])
    expect(removed.builtins).toEqual(original.builtins)
    expect(withApp(removed, 'saved-app', true, false)).toEqual(original)
  })
  it('recovers corrupt membership and drops invalid values', () => {
    expect(readStripApps('{', false).builtins).toEqual([])
    expect(readStripApps('{"builtins":["files","bad"],"removed":[42,"abc"]}', true)).toEqual({
      builtins: ['files'],
      removed: ['abc']
    })
  })
})
