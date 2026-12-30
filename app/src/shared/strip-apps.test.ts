import { describe, expect, it } from 'vitest'
import { BUILTIN_APPS, readStripApps, withApp, orderedApps, moveApp } from './strip-apps'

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

it('shares a stable mixed order, including removal and addition again', () => {
  const apps = [{ id: 'notes' }, { id: 'freezer' }]
  const membership = { builtins: ['browser', 'files', 'term', 'board'], removed: [] }
  const ids = (s: { builtins: string[]; removed: string[] }) =>
    orderedApps(s, apps).map((a) => a.app.id)
  const expected = ['notes', 'freezer', 'files', 'board', 'term', 'browser']
  expect(ids(membership)).toEqual(expected)
  const removed = withApp(withApp(membership, 'files', false, true), 'notes', false, false)
  expect(ids(removed)).toEqual(['freezer', 'board', 'term', 'browser'])
  expect(ids(withApp(withApp(removed, 'notes', true, false), 'files', true, true))).toEqual(
    expected
  )
})

describe('the person’s own order', () => {
  const all = BUILTIN_APPS.map((b) => b.id)
  const apps = [{ id: 'notes' }, { id: 'freezer' }]
  const start = readStripApps(null, true)
  const ids = (s: typeof start, list = apps): string[] => orderedApps(s, list).map((a) => a.app.id)
  const move = (s: typeof start, id: string, to: number, list = apps): typeof start =>
    moveApp(
      s,
      list.map((a) => a.id),
      ids(s, list),
      id,
      to
    )

  it('is today’s order until something moves, and moving nothing saves nothing', () => {
    expect(ids(start)).toEqual(['notes', 'freezer', ...all])
    expect(move(start, 'notes', 0)).toBe(start)
    expect(move(start, 'notes', -1)).toBe(start)
    expect(move(start, 'gone', 1)).toBe(start)
  })
  it('mixes own apps and tools, up, down and to either end', () => {
    const s = move(start, 'term', 0)
    expect(ids(s)).toEqual(['term', 'notes', 'freezer', 'files', 'board', 'browser', 'contacts', 'builds'])
    expect(ids(move(s, 'term', 99)).at(-1)).toBe('term')
    expect(ids(move(s, 'notes', 2)).slice(0, 3)).toEqual(['term', 'freezer', 'notes'])
  })
  it('survives a restart, and reads old or damaged data', () => {
    const s = move(start, 'browser', 0)
    expect(readStripApps(JSON.stringify(s), true)).toEqual(s)
    expect(readStripApps(JSON.stringify(start), true).order).toBeUndefined()
    const bad = readStripApps('{"builtins":["files"],"removed":[],"order":[3,"files","files","ghost"]}', true)
    expect(bad.order).toEqual(['files', 'files', 'ghost'])
    expect(ids(bad)).toEqual(['notes', 'freezer', 'files'])
    expect(readStripApps('{"builtins":[],"removed":[],"order":"x"}', true).order).toBeUndefined()
  })
  it('gives a removed app or tool its place back', () => {
    let s = move(move(start, 'files', 0), 'notes', 3)
    const before = ids(s)
    s = withApp(withApp(s, 'notes', false, false), 'files', false, true)
    s = move(s, 'browser', 0)
    s = move(s, 'browser', ids(s).length - 2)
    s = withApp(withApp(s, 'notes', true, false), 'files', true, true)
    expect(ids(s).indexOf('files')).toBe(0)
    expect(ids(s).indexOf('notes')).toBe(before.indexOf('notes'))
  })
  it('puts a new app after the other own apps, and a new tool before the one that follows it', () => {
    const s = move({ ...start, builtins: all.filter((b) => b !== 'term') }, 'freezer', 3)
    expect(ids(s)).toEqual(['notes', 'files', 'board', 'freezer', 'browser', 'contacts', 'builds'])
    const more = [...apps, { id: 'bills' }]
    expect(ids(s, more)).toEqual(['notes', 'files', 'board', 'freezer', 'bills', 'browser', 'contacts', 'builds'])
    // Term was never added, yet the first move gave it the place it would have had.
    expect(ids(withApp(s, 'term', true, true))).toEqual(
      ['notes', 'files', 'board', 'term', 'freezer', 'browser', 'contacts', 'builds']
    )
    // A saved order that has never heard of a tool.
    expect(ids({ ...start, order: ['browser', 'notes'] }, [{ id: 'notes' }])).toEqual(
      ['files', 'board', 'term', 'browser', 'contacts', 'builds', 'notes']
    )
    // No own app placed yet: the first one leads.
    expect(ids({ ...start, order: all }, [{ id: 'notes' }])[0]).toBe('notes')
  })
  it('keeps what is not on screen in place: hidden Builds, another workspace’s app', () => {
    let s = move(start, 'builds', 2)
    const shown = ids(s).filter((x) => x !== 'builds')
    s = moveApp(s, ['notes', 'freezer'], shown, 'term', 0)
    expect(ids(s)).toEqual(['term', 'notes', 'freezer', 'builds', 'files', 'board', 'browser', 'contacts'])
    // Moving in a workspace that does not know `freezer` leaves it saved.
    s = move(s, 'browser', 0, [{ id: 'notes' }])
    expect(s.order).toContain('freezer')
  })
})
