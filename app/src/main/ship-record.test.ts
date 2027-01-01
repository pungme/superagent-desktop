import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
const kv = vi.hoisted(() => new Map<string, string>())
vi.mock('./store', () => ({ kvGet: (k: string) => kv.get(k) ?? null, kvSet: (k: string, v: string) => void kv.set(k, v), kvDel: (k: string) => void kv.delete(k) }))
import { dropped, forgetShip, lookForRemoved, lookInStore, noted, noteShip, shipRecord, sure, UNDO_MS, type ShipRecord } from './ship-record'
import { shipResult } from './ship-result'
import { readData, type AppPaths } from './user-app-files'

const A = 'c-aaaaaaaa'
const B = 'c-bbbbbbbb'
type Row = Record<string, unknown>
const begin = (id: string): Row => ({ id, project: 'shop', where: '/shop', kind: 'web', began: 1 })
const bad = { id: `${A}-s2-status`, check: A, title: 'Orders does not open', weight: 'stops', seen: 2, tries: 2, picture: 'data:x' }
const gap = { id: `${A}-x8000`, check: A, what: 'Buttons: Buy', why: 'Nobody pressed it.' }
const put = { screens: [{ id: `${A}-s1`, check: A, name: 'Start', state: 'fine' }, { id: `${A}-s2`, check: A, name: 'Orders', state: 'problem' }], problems: [bad], skipped: [gap] }
const end = { checks: [{ id: A, looked: true, whole: true, opened: 2, over: 9 }, { id: A, ended: true }] }
const full = (): ShipRecord => [{ checks: [begin(A)] }, put, end].reduce((r: ShipRecord | undefined, p) => noted(r, p as never, () => ['c-00000000']), undefined)!
const lists = (o: Record<string, Row[]>) => (l: string): Row[] => o[l] ?? []
const row = { ...begin(A), looked: true, whole: true, ended: true, opened: 2, over: 9 }
const line = (o: Record<string, Row[]>, r: ShipRecord | undefined = full()): string | undefined => shipResult(lists(o), [], r)?.text
const TRUE = '1 thing to fix first, 1 thing not checked'

it('what was measured counts, whatever the page makes of its store', () => {
  expect(line({ checks: [row], ...put })).toBe(TRUE)
  const good = { id: `${A}-s2`, check: A, name: 'Orders', state: 'fine' }
  for (const [how, o] of Object.entries({
    'all taken out': { checks: [row] },
    'made small': { checks: [row], ...put, problems: [{ ...bad, weight: 'small', seen: 1 }], screens: [good] },
    'said to be gone': { checks: [row], ...put, problems: [{ ...bad, gone: '2026-12-31' }] },
    'given to another check': { checks: [row], ...put, problems: [{ ...bad, check: 'c-x' }] },
    'not over any more': { checks: [{ ...row, ended: false, whole: false }], ...put },
    'a newer check that nobody began': { checks: [row, { ...row, id: B }], ...put, screens: [...put.screens, { id: `${B}-s1`, check: B, name: 'x', state: 'fine' }] }
  })) expect(line(o), how).toBe(TRUE)
  // A gap taken out by a mark of its own, in an entry of its own.
  const r = noted(noted(noted(undefined, { checks: [begin(A)] }, () => []), { ...put, problems: [] }, () => []), end as never, () => [])
  expect(line({ checks: [row], skipped: [{ id: 'z', check: A, what: 'Buttons: Buy', aside: true }] }, r)).toBe('No problem in what I opened, 1 thing not checked')
  expect(JSON.stringify(full())).not.toContain('data:x')
})
it('what the agent found itself is read from the store', () => {
  expect(line({ checks: [row], ...put, problems: [{ id: `${A}-a-x`, check: A, title: 'x', weight: 'stops', seen: 2 }] })).toBe('2 things to fix first, 1 thing not checked')
})
it('a check the person removed is gone, and the order is the one they began in', () => {
  const r = noted(full(), { checks: [begin(B)] }, () => [])
  const b = begin(B)
  expect(shipResult(lists({ checks: [b, row] }), [], r)).toMatchObject({ id: B })
  // The older one alone would read as the newest.
  expect(shipResult(lists({ checks: [row], ...put }), [], r)).toMatchObject({ id: A, text: `The newest check was removed. The last one kept: ${TRUE}` })
  expect(shipResult(lists({ checks: [{ ...row, id: 'c-cccccccc' }] }), [], r)).toEqual({ text: 'The newest check was removed', over: true, id: B, next: 'Check it again' })
  expect(shipResult(lists({ checks: [] }), [], r)?.text).toBe('The newest check was removed')
  // It waits for the page still, or an older one was removed: nothing to say.
  expect(shipResult(lists({ checks: [row] }), [{ put: { checks: [b] } }], r)?.text).toBe('No verdict yet')
  expect(shipResult(lists({ checks: [b] }), [], r)?.text).toBe('No verdict yet')
  // Put back, it has the result it had.
  expect(line({ checks: [row] })).toBe(TRUE)
})
it('with the app goes what was kept of its checks', () => {
  for (const id of ['one', 'two']) noteShip(id, { checks: [begin(A)] } as never, () => [])
  noteShip('one', put as never, () => [])
  expect(kv.get('shipKept.one')).toContain('Orders does not open')
  forgetShip('one')
  expect([shipRecord('one'), [...kv.keys()]]).toEqual([undefined, ['shipKept.two']])
})
it('a removed check goes from the record once Undo is over, and no page brings it back', () => {
  vi.useFakeTimers()
  const key = 'shipKept.r'
  let store = [A]
  const look = (): void => lookForRemoved('r', () => ({ ids: store }))
  noteShip('r', { checks: [begin(A)] } as never, () => [])
  // Not taken in by the page yet: that is no removal.
  store = []
  look()
  vi.advanceTimersByTime(UNDO_MS * 2)
  for (const p of [put, end]) noteShip('r', p as never, () => [])
  store = [A]
  look()
  // Removed, and Undo pressed.
  store = []
  look()
  vi.advanceTimersByTime(UNDO_MS / 2)
  store = [A]
  look()
  vi.advanceTimersByTime(UNDO_MS * 2)
  expect(kv.get(key)).toContain('Orders does not open')
  store = []
  look()
  vi.advanceTimersByTime(UNDO_MS + 1)
  expect(kv.get(key)).not.toMatch(/Orders|Buy|Start/)
  const say = (o: Record<string, Row[]>): string | undefined => shipResult(lists(o), [], shipRecord('r'))?.text
  expect(say({})).toBe('The newest check was removed')
  // Written back by a page, or added to by an agent that goes on: it stays removed.
  noteShip('r', put as never, () => [])
  expect(say({ checks: [{ ...row, id: A }], screens: [{ id: 's', check: A, name: 'x', state: 'fine' }] })).toBe('The newest check was removed')
  expect(kv.get(key)).not.toContain('Orders')
  // With the next check not even its id is left; and an older one that goes leaves nothing.
  noteShip('r', { checks: [begin(B)] } as never, () => [])
  expect(Object.keys(shipRecord('r')!.checks)).toEqual([B])
  expect(Object.keys(dropped(noted(full(), { checks: [begin(B)] }, () => []), A).checks)).toEqual([B])
  forgetShip('r')
  vi.useRealTimers()
})
describe('a store nobody can read says nothing about what was removed', () => {
  const dirs: string[] = []
  afterEach(() => {
    forgetShip('u')
    vi.useRealTimers()
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  /** Two checks with a measured name each, both seen in a real file. */
  const two = () => {
    vi.useFakeTimers()
    const dir = mkdtempSync(join(tmpdir(), 'ship-record-'))
    dirs.push(dir)
    const file = join(dir, 'data.json')
    const write = (...ids: string[]): void => writeFileSync(file, JSON.stringify({ 'd:checks': JSON.stringify(ids.map(begin)) }))
    const look = (): void => lookForRemoved('u', () => lookInStore(file))
    for (const [id, name] of [[A, 'First page'], [B, 'Second page']]) noteShip('u', { checks: [begin(id)], screens: [{ id: `${id}-s1`, check: id, name, state: 'fine' }] } as never, () => [])
    write(A, B)
    look()
    const names = (): string[] => ['First page', 'Second page'].filter((n) => kv.get('shipKept.u')!.includes(n))
    const later = (): void => void (look(), vi.advanceTimersByTime(UNDO_MS + 1), look(), vi.advanceTimersByTime(UNDO_MS + 1))
    /** As every other reader does: empty, and the file moved aside. */
    const read = (): void => void expect({ ...readData({ data: file } as AppPaths) }).toEqual({})
    return { file, dir, write, look, names, later, read }
  }
  const BOTH = ['First page', 'Second page']
  const again = async (file: string): Promise<(after?: number) => void> => {
    // Superagent opened again: nothing but what is saved is known.
    vi.resetModules()
    const m = await import('./ship-record')
    return () => { m.lookForRemoved('u', () => m.lookInStore(file)); vi.advanceTimersByTime(UNDO_MS + 1) }
  }

  for (const [how, text] of Object.entries({ 'no JSON': '{"d:checks": "[{', empty: '', 'no list in it': '{"d:picked":"1"}', 'a list that is none': '{"d:checks":"{}"}', 'a broken list': '{"d:checks":"[{"}', null: 'null' }))
    it(`not readable (${how})`, () => {
      const t = two()
      writeFileSync(t.file, text)
      t.later()
      expect(t.names()).toEqual(BOTH)
    })
  it('moved aside by the next reader, then not there, also after a restart', async () => {
    const t = two()
    writeFileSync(t.file, '{oh')
    t.read()
    expect(readdirSync(t.dir).join()).toMatch(/^data\.json\.unreadable-\d+$/)
    t.later()
    expect(t.names()).toEqual(BOTH)
    const look = await again(t.file)
    look()
    look()
    expect(t.names()).toEqual(BOTH)
  })
  it('not there at all', () => {
    const t = two()
    rmSync(t.file)
    t.later()
    expect(t.names()).toEqual(BOTH)
  })
  it('a new store in its place, with or without a look in between, also after a restart', async () => {
    for (const between of [true, false]) {
      const t = two()
      writeFileSync(t.file, '{oh')
      t.read()
      if (between) t.look()
      t.write()
      t.later()
      expect(t.names(), String(between)).toEqual(BOTH)
      const look = await again(t.file)
      look()
      look()
      expect(t.names(), String(between)).toEqual(BOTH)
      forgetShip('u')
    }
  })
  it('unreadable only when Undo is over: it stays', () => {
    const t = two()
    t.write(B)
    t.look()
    vi.advanceTimersByTime(UNDO_MS / 2)
    writeFileSync(t.file, '{oh')
    vi.advanceTimersByTime(UNDO_MS)
    expect(t.names()).toEqual(BOTH)
  })
  it('a removal in a store that can be read still works, also long after one was lost', () => {
    const t = two()
    t.write(B)
    t.later()
    expect(t.names()).toEqual(['Second page'])
    forgetShip('u')
    const u = two()
    writeFileSync(u.file, '{oh')
    u.read()
    u.write(A, B)
    u.look()
    u.write(B)
    u.later()
    expect(u.names()).toEqual(['Second page'])
    u.write()
    u.later()
    expect(u.names()).toEqual([])
  })
})
it('checks from before there was a record read as they did', () => {
  const old = { ...row, id: 'c-00000000' }
  const s = [{ id: 's', check: old.id, name: 'x', state: 'fine' }]
  expect(shipResult(lists({ checks: [old], screens: s }))?.text).toBe('No problems found')
  expect(line({ checks: [old], screens: s })).toBe('The newest check was removed. The last one kept: No problems found')
  expect(line({ checks: [old, row], screens: s })).toBe(TRUE)
  const many = Array.from({ length: 25 }, (_, i) => `c-${String(i).padStart(8, '0')}`).reduce((r: ShipRecord | undefined, id) => noted(r, { checks: [begin(id)] }, () => []), undefined)!
  expect([Object.keys(many.checks).length, many.old.length]).toEqual([20, 5])
  expect(sure(lists({ checks: [{ id: 'c-00000001' }] }), many)('checks')).toHaveLength(1)
})
