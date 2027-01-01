import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

/** The very code of the page, so the test and the person see the same verdict. */
const page = readFileSync(join(__dirname, 'catalog', 'ship-check.html'), 'utf8')
type Row = Record<string, unknown>
const verdictOf = new Function(`${/\/\* verdict \*\/([\s\S]*?)\/\* end \*\//.exec(page)![1]}; return verdictOf`)() as (c: Row, s: Row[], p: Row[], k: Row[]) => { is: string; first: Row[]; small: Row[]; once: Row[]; shaky: Row[]; left: Row[]; aside: Row[]; maybe: Row[]; opened: number }

const done = { ended: true, kind: 'web', looked: true, whole: true }
const fine = { name: 'Cart', state: 'fine' }
const bug = { title: 'Total is wrong', weight: 'stops', tries: 2, seen: 2 }

it('ready only when it ended, opened something, and left nothing out', () => {
  expect(verdictOf(done, [fine], [], []).is).toBe('ready')
  expect(verdictOf({}, [fine], [], []).is).toBe('open')
  expect(verdictOf(done, [], [], []).is).toBe('failed')
  expect(verdictOf(done, [fine], [], [{ what: 'Payment' }]).is).toBe('part')
  expect(verdictOf(done, [fine, { name: 'Account', state: 'unopened' }], [], []).is).toBe('part')
  // A screen it began and never finished was not checked either.
  expect(verdictOf(done, [fine, { name: 'Orders', state: 'trying' }], [], []).left).toEqual([{ what: 'Orders', why: 'Not finished' }])
  expect(verdictOf({ ...done, failed: 'The server stopped.' }, [fine], [], []).is).toBe('part')
  expect(verdictOf({ ended: true, failed: 'Packages are missing.' }, [], [], []).is).toBe('failed')
})
it('a web app is ready only when Superagent opened its screens itself', () => {
  expect(verdictOf({ ...done, looked: undefined }, [fine], [], [])).toMatchObject({ is: 'part', left: [{ what: 'The first round' }] })
  // It did not watch all of it, or its record is gone: it cannot tell, and says so.
  expect(verdictOf({ ...done, whole: undefined }, [fine], [], [])).toMatchObject({ is: 'part', left: [{ what: 'Whether that was all' }] })
  expect(verdictOf({ ...done, whole: false }, [fine], [], []).is).toBe('part')
  expect(verdictOf({ ...done, kind: 'web', looked: true }, [fine], [], []).is).toBe('ready')
})
it('a problem counts only when it came back', () => {
  // Once is not one to fix, and it is not "ready" either.
  for (const [seen, is] of [[undefined, 'shaky'], [1, 'shaky'], [0, 'ready']] as const) {
    const v = verdictOf(done, [fine], [{ ...bug, seen }], [])
    expect([v.is, v.first.length, v.once.length]).toEqual([is, 0, 1])
  }
  expect(verdictOf(done, [fine], [{ ...bug, seen: 1, weight: 'small' }], []).is).toBe('ready')
  expect(verdictOf(done, [fine], [bug], [])).toMatchObject({ is: 'fix', first: [bug] })
  // Known already while the check goes on.
  expect(verdictOf({}, [fine], [bug], []).is).toBe('fix')
  expect(verdictOf(done, [fine], [{ ...bug, gone: '2026-12-30' }], []).is).toBe('ready')
})
it('a measured screen that did not open is not made up for by the agent’s word', () => {
  const m = { id: 'c-0a1b2c3d-s1', name: 'Start page', state: 'unopened', why: 'Nothing answered' }
  const told = { id: 'c-0a1b2c3d-a-start', name: 'Start', state: 'fine' }
  expect(verdictOf({ ...done, looked: undefined }, [m, told], [], [])).toMatchObject({ is: 'failed', opened: 0 })
  expect(verdictOf(done, [{ ...m, state: 'fine' }, told, { ...told, name: 'Cart' }], [], [])).toMatchObject({ is: 'ready', opened: 1 })
  // Named by both: Superagent's reason stands.
  expect(verdictOf(done, [{ ...m, state: 'fine' }], [], [{ id: 'c-0a1b2c3d-x8000', what: 'Buttons: Buy', why: 'Nobody pressed it.' }, { id: 'c-0a1b2c3d-a-b', what: 'buttons: buy', why: 'It works.' }]).left).toMatchObject([{ why: 'Nobody pressed it.' }])
})
it('what a later check saw fixed was there in this one', () => {
  const c = { ...done, id: 'c-1' }
  expect(verdictOf(c, [fine], [{ ...bug, gone: '2026-12-30', goneIn: 'c-2' }], []).is).toBe('fix')
})
it('small things do not hold a release back, and the same gap is named once', () => {
  expect(verdictOf(done, [fine], [{ ...bug, weight: 'small' }], [])).toMatchObject({ is: 'ready', small: [{}] })
  expect(verdictOf(done, [fine, { name: 'Payment', state: 'unopened' }], [], [{ what: 'payment', why: 'never pays' }]).left).toHaveLength(1)
})
it('ready is said of a web app alone', () => {
  for (const kind of ['iphone', 'mac', 'other']) expect(verdictOf({ ...done, kind }, [fine], [], []).is, kind).toBe('part')
  expect(verdictOf({ ...done, kind: 'live' }, [fine], [], []).is).toBe('ready')
})
it('ready, apart from what Superagent leaves alone on purpose', () => {
  const out = { what: 'Log out', aside: 'yes' }
  expect(verdictOf(done, [fine], [], [out])).toMatchObject({ is: 'ready', aside: [out], left: [] })
  // The agent names it too, in its own words: the same thing.
  expect(verdictOf(done, [fine], [], [out, { what: 'log out', why: 'x' }]).is).toBe('ready')
  // Without Superagent's mark it is a gap like any other.
  expect(verdictOf(done, [fine], [], [{ what: 'Log out' }]).is).toBe('part')
  expect(verdictOf(done, [fine], [], [out, { what: 'Buttons: Buy' }]).is).toBe('part')
  expect(verdictOf(done, [fine], [{ ...bug, seen: 1 }], [out]).is).toBe('shaky')
})
it('it never says that an app is ready, and always says what a check cannot see', () => {
  expect(page).not.toMatch(/>Ready|'Ready|all fine|every button/)
  expect(page).toContain('No problems found')
  expect(page).toContain('A check cannot see everything')
})
it('a line that may react to a press is named and does not change the result', () => {
  const row = { what: 'Lines of a list: Order A', maybe: true }
  expect(verdictOf(done, [fine], [], [row])).toMatchObject({ is: 'ready', maybe: [row], left: [] })
  expect(verdictOf(done, [fine], [], [row, { what: 'Buttons: Buy' }])).toMatchObject({ is: 'part', left: [{ what: 'Buttons: Buy' }] })
})
it('the page takes pictures only as small picture data', () => {
  const CHECK: Record<string, (v: unknown) => unknown> = {}
  new Function('CHECK', /CHECK\.picture = .*/.exec(page)![0])(CHECK)
  expect(CHECK.picture('data:image/jpeg;base64,/9j/4AAQ')).toBeTruthy()
  for (const v of ['https://example.com/a.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:text/html;base64,PGI+', 'data:image/png;base64,"><b>', 3]) expect(CHECK.picture(v)).toBeUndefined()
})
