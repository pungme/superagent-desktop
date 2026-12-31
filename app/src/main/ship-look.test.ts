import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser } from '@playwright/test'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { webSample } from '../../e2e/_ship-samples'
import { LOG_OUT, shipLook, type LookBrowser, type Looked } from './ship-look'

/** The real first round over the sample café, with bugs and without, in a plain headless browser. */
let browser: Browser
const root = mkdtempSync(join(tmpdir(), 'ship-look-'))
const running: ChildProcess[] = []
const said: string[] = []
beforeAll(async () => void (browser = await chromium.launch({ args: ['--use-mock-keychain', '--password-store=basic'] })))
afterAll(async () => {
  await browser?.close()
  for (const p of running) p.kill()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})
let made = 0
async function serve(bugs: boolean): Promise<string> {
  const p = spawn(process.execPath, ['server.mjs'], { cwd: webSample(join(root, `cafe-${++made}`), bugs), env: { ...process.env, PORT: '0' } })
  running.push(p)
  return new Promise((r) => p.stdout!.on('data', (d) => (said.push(String(d)), /http:\S+/.test(String(d)) && r(/http:\S+/.exec(String(d))![0]))))
}
async function drive(): Promise<LookBrowser> {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
  let status = 0
  page.on('response', (r) => r.request().isNavigationRequest() && r.frame() === page.mainFrame() && (status = r.status()))
  const net: { url: string; status?: number; ts: number }[] = []
  page.on('response', (r) => net.push({ url: r.url(), status: r.status(), ts: Date.now() }))
  return {
    open: async (url) => (await page.goto(url), page.url()),
    run: (js) => page.evaluate(js),
    picture: async () => 'data:image/jpeg;base64,' + (await page.screenshot({ type: 'jpeg', quality: 40 })).toString('base64'),
    net: (ts) => net.filter((n) => n.ts >= ts),
    status: () => status,
    held: () => [],
    hosts: () => [],
    errors: () => [],
    wait: (ms) => page.waitForTimeout(ms),
    waited: () => 0,
    file: async (url) => ((await page.request.head(url)).ok() ? null : 'It answers with an error (404).')
  }
}
const round = async (bugs: boolean, max?: number): Promise<Looked> => shipLook(await drive(), { check: 'c', start: await serve(bugs), max }, () => undefined)
const counted = (r: Looked): string[] => r.problems.filter((p) => p.seen >= 2).map((p) => p.title).sort()

it.concurrent('finds what is broken, and what went wrong once is opened a third time and kept', async () => {
  const r = await round(true)
  expect(counted(r)).toEqual(['Missing pictures on “Start page”', '“Gift cards” does not open', '“Menu” is wider than the window', '“Opening hours” stays empty'])
  expect(r.problems.filter((p) => p.seen < 2)).toMatchObject([{ title: '“News” sometimes does not open', weight: 'stops', tries: 3, seen: 1 }])
  expect(r.screens.find((s) => s.name === 'News')).toMatchObject({ state: 'problem' })
  expect(r.problems.every((p) => p.picture)).toBe(true)
  expect(r.screens.find((s) => s.name === 'Account')).toMatchObject({ state: 'unopened', why: 'It asks for a sign-in.' })
})
it.concurrent('raises nothing on the app without bugs, and says what it could not open', async () => {
  const r = await round(false)
  expect(counted(r)).toEqual([])
  expect(r.screens.filter((s) => s.state === 'problem')).toEqual([])
  expect(r.screens.filter((s) => s.state === 'unopened').map((s) => s.name)).toEqual(['Account'])
  expect(r.screens.every((s) => s.state !== 'trying')).toBe(true)
  expect(r.left).toEqual([{ ...LOG_OUT }, { what: 'Our roaster (example.com)', why: 'It leads to another site.' }, { what: 'Menu as a file', why: 'It answers with an error (404).' }])
})
it.concurrent('never follows a link that does something, and names what it did not reach', async () => {
  const r = await round(false, 2)
  expect(r.screens.filter((s) => s.why === 'Not reached in the first round.').length).toBeGreaterThan(2)
  expect(said.join('')).not.toContain('LOGOUT')
})

const made_up = (over: Partial<LookBrowser>, page: object = {}): LookBrowser => ({
  open: async (u) => u, status: () => 200, held: () => [], hosts: () => [], net: () => [], errors: () => [], wait: async () => undefined, waited: () => 0, file: async () => null,
  picture: async () => 'data:image/jpeg;base64,/9j/', run: async () => ({ title: 'T', text: 9, things: 1, broken: [], wide: 0, password: false, links: [], ...page }), ...over
})
const link = (url: string, name: string, main = true): object => ({ url: `https://shop.example${url}`, name, main })
it('of a live app: the given page and the plain pages of its main navigation, and the rest is named', async () => {
  const opened: string[] = []
  const links = [link('/menu', 'Menu'), link('/orders?id=3', 'Order 3'), link('/story', 'Our story', false), link('/reset-demo', 'Start over'), link('/x', 'Delete account')]
  const r = await shipLook(made_up({ open: async (u) => (opened.push(new URL(u).pathname), u) }, { links }), { check: 'c', start: 'https://shop.example/', live: true, more: ['https://shop.example/admin'] }, () => undefined)
  expect(opened).toEqual(['/', '/menu'])
  expect(r.left.map((x) => x.what)).toEqual(['Order 3', 'Our story', 'Start over', 'Delete account'])
})
it('pages that never end are given up after four, and Stop ends the round', async () => {
  let n = 0
  const links = Array.from({ length: 9 }, (_, i) => link(`/p${i}`, `P${i}`))
  const slow = Object.assign(new Error('late'), { slow: true })
  const r = await shipLook(made_up({ open: async (u) => { if (++n > 1) throw slow; return u } }, { links }), { check: 'c', start: 'https://shop.example/' }, () => undefined)
  expect(n).toBeLessThan(9)
  expect(r.screens.filter((s) => s.state === 'unopened')).toHaveLength(9)
  n = 0
  const stopped = await shipLook(made_up({ open: async (u) => (n++, u) }, { links }), { check: 'c', start: 'https://shop.example/', stopped: () => n >= 2 }, () => undefined)
  expect([n, stopped.screens.length]).toEqual([2, 1])
})
it('a page that is empty because the check held something back is no fault of the app', async () => {
  const r = await shipLook(made_up({ held: () => [{ what: 'POST x', host: 'x', kind: 'own' }] }, { text: 0, things: 0 }), { check: 'c', start: 'http://localhost:3000/' }, () => undefined)
  expect(r.problems).toEqual([])
  expect(r.screens[0].state).toBe('unopened')
})

const page = (over: object = {}): object => ({ title: 'T', text: 9, things: 1, broken: [], wide: 0, password: false, links: [], buttons: [], more: 0, ...over })
/** A site by path: what each visit there gives, the last one from then on. */
const site = (at: Record<string, (object | 'no answer' | number)[]>, over: Partial<LookBrowser> = {}): { b: LookBrowser; visits: string[] } => {
  const visits: string[] = []
  let status = 200
  let now: object = page()
  return {
    visits,
    b: made_up({
      open: async (u) => {
        const path = new URL(u).pathname
        const all = at[path] ?? [page()]
        const x = all[Math.min(visits.filter((v) => v === path).length, all.length - 1)]
        visits.push(path)
        if (x === 'no answer') throw new Error('ERR_CONNECTION_REFUSED')
        status = typeof x === 'number' ? x : 200
        now = typeof x === 'number' ? page() : x
        return u
      },
      run: async () => now,
      status: () => status,
      ...over
    })
  }
}
const start = (...paths: string[]): object => page({ links: paths.map((p) => link(p, p.slice(1))) })
const go = (s: { b: LookBrowser }): Promise<Looked> => shipLook(s.b, { check: 'c', start: 'https://shop.example/' }, () => undefined)
it('a fault that stops a user, seen once in any visit, is never dropped', async () => {
  for (const [name, visits, seen, tries] of [
    ['once, then fine twice', [500, page(), page()], 1, 3],
    ['fine to look at, but small things made it look again', [page({ wide: 90 }), 500, page()], 1, 3],
    ['a second visit without an answer', [page({ wide: 90 }), 'no answer', page()], 1, 3],
    ['the first without an answer', ['no answer', page(), page()], 1, 3],
    ['wrong, fine, wrong', [500, page(), 500], 2, 3],
    ['empty once', [page({ text: 0, things: 0 }), page(), page()], 1, 3]
  ] as const) {
    const s = site({ '/': [start('/a')], '/a': visits as never })
    const r = await go(s)
    expect(r.problems.filter((p) => p.weight === 'stops'), name).toMatchObject([{ title: expect.stringMatching(/^“.+” sometimes does not open$/), seen, tries }])
    expect(s.visits.filter((v) => v === '/a'), name).toHaveLength(3)
  }
  expect((await go(site({ '/': [start('/a')], '/a': [500] }))).problems).toMatchObject([{ title: '“a” does not open', seen: 2, tries: 2 }])
  expect((await go(site({ '/': [start('/a')], '/a': ['no answer'] }))).screens[1]).toMatchObject({ state: 'unopened' })
  // Its server was still starting.
  expect((await go(site({ '/': ['no answer', page()] }))).problems).toEqual([])
})
it('names links to other sites, too many links, and every button it saw', async () => {
  const r = await go(site({ '/': [page({ more: 40, buttons: ['Buy it all'], links: [{ url: 'http://elsewhere.invalid/pay', name: 'Pay at our partner', main: false }, { url: 'mailto:a@example.com', name: 'Write to us', main: false }] })] }))
  expect(r.left).toEqual([{ what: '40 more links on “Start page”', why: expect.any(String) }, { what: 'Pay at our partner (elsewhere.invalid)', why: 'It leads to another site.' }, { what: 'Write to us (mailto)', why: 'It opens another program.' }])
  expect(r.buttons).toEqual(['Buy it all'])
})
it('left aside: Log out, and files that are there; nothing else', async () => {
  const links = [link('/logout', 'Log out'), link('/guide.pdf', 'Guide'), link('/gone.pdf', 'Old guide'), link('/x.pdf?key=1', 'Bill'), link('/orders/3/ship', 'Log out everybody'), link('/reset', 'Start over')]
  const r = await go(site({ '/': [page({ links })] }, { file: async (u) => (/gone/.test(u) ? 'It answers with an error (404).' : null) }))
  expect(r.left.filter((x) => x.aside).map((x) => x.what).sort()).toEqual(['Log out', 'guide.pdf'])
  expect(r.left.filter((x) => !x.aside).map((x) => x.what).sort()).toEqual(['Bill', 'Log out everybody', 'Old guide', 'Start over'])
})
