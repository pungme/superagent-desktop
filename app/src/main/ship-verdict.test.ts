import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

/** The very code of the page, so the test and the person see the same verdict. */
const page = readFileSync(join(__dirname, 'catalog', 'ship-check.html'), 'utf8')
type Row = Record<string, unknown>
const verdictOf = new Function(`${/\/\* verdict \*\/([\s\S]*?)\/\* end \*\//.exec(page)![1]}; return verdictOf`)() as (c: Row, s: Row[], p: Row[], k: Row[]) => { is: string; first: Row[]; small: Row[]; once: Row[]; left: Row[]; opened: number }

const done = { ended: true }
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
  expect(verdictOf({ ended: true, failed: 'The server stopped.' }, [fine], [], []).is).toBe('part')
  expect(verdictOf({ ended: true, failed: 'Packages are missing.' }, [], [], []).is).toBe('failed')
})
it('a web app is ready only when Superagent opened its screens itself', () => {
  expect(verdictOf({ ...done, kind: 'web' }, [fine], [], [])).toMatchObject({ is: 'part', left: [{ what: 'The first round' }] })
  expect(verdictOf({ ...done, kind: 'web', looked: true }, [fine], [], []).is).toBe('ready')
})
it('a problem counts only when it came back', () => {
  for (const seen of [undefined, 0, 1]) {
    const v = verdictOf(done, [fine], [{ ...bug, seen }], [])
    expect([v.is, v.first.length, v.once.length]).toEqual(['ready', 0, 1])
  }
  expect(verdictOf(done, [fine], [bug], [])).toMatchObject({ is: 'fix', first: [bug] })
  // Known already while the check goes on.
  expect(verdictOf({}, [fine], [bug], []).is).toBe('fix')
  expect(verdictOf(done, [fine], [{ ...bug, gone: '2026-12-30' }], []).is).toBe('ready')
})
it('small things do not hold a release back, and the same gap is named once', () => {
  expect(verdictOf(done, [fine], [{ ...bug, weight: 'small' }], [])).toMatchObject({ is: 'ready', small: [{}] })
  expect(verdictOf(done, [fine, { name: 'Payment', state: 'unopened' }], [], [{ what: 'payment', why: 'never pays' }]).left).toHaveLength(1)
})
it('the page takes pictures only as small picture data', () => {
  const CHECK: Record<string, (v: unknown) => unknown> = {}
  new Function('CHECK', /CHECK\.picture = .*/.exec(page)![0])(CHECK)
  expect(CHECK.picture('data:image/jpeg;base64,/9j/4AAQ')).toBeTruthy()
  for (const v of ['https://example.com/a.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:text/html;base64,PGI+', 'data:image/png;base64,"><b>', 3]) expect(CHECK.picture(v)).toBeUndefined()
})
