import { chromium, type Browser } from '@playwright/test'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { answerFault, collect, consoleFault, newLedger, restOf, sawPage, things, wasFilled, wasTried, type Ledger, type Shown, type Target } from './ship-ledger'

/** What Superagent finds on a page by itself, in a plain headless browser, and what of it is still open. */
let browser: Browser
beforeAll(async () => void (browser = await chromium.launch({ args: ['--use-mock-keychain', '--password-store=basic'] })))
afterAll(() => browser?.close())
const open = async (html: string): Promise<{ see: () => Promise<Shown>; js: (x: string) => Promise<unknown>; at: (sel: string) => Promise<Target> }> => {
  const p = await browser.newPage()
  await p.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><body>${html}</body>` }))
  await p.goto('http://shop.example/a')
  return {
    see: () => p.evaluate(things([])) as Promise<Shown>,
    js: (x) => p.evaluate(x),
    at: (sel) => p.evaluate(`(() => {${collect([])}\n const f = found.find((x) => x.e.matches(${JSON.stringify(sel)})); return { kind: f.kind, words: f.words, n: f.n, page, sig } })()`) as Promise<Target>
  }
}
const names = (l: Ledger): object => Object.fromEntries(Object.entries(restOf(l)).filter(([, v]) => (Array.isArray(v) ? v.length : v)))

it('finds everything there is to press, open and fill in, also in a closed menu', async () => {
  for (const [html, rest] of [
    ['<button>Buy</button><button disabled>Later</button>', { press: ['Buy'] }],
    ['<nav style="display:none"><a href=/orders>Orders</a><button>Pay</button></nav>', { press: ['Pay'], links: ['Orders'] }],
    ['<div onclick="1">Buy it all</div><span role=tab>Orders</span><div role=menuitem>Refund</div><div role=switch>Dark</div>', { press: ['Buy it all', 'Refund', 'Orders', 'Dark'] }],
    ['<div style="cursor:pointer"><b>A card</b></div>', { press: ['A card'] }],
    ['<label><input type=checkbox> Express</label><select aria-label=Size><option>S</select>', { fields: ['Express', 'Size'] }],
    ['<form action=/find><input name=q placeholder=Search></form>', { fields: ['Search'], forms: ['Search'] }],
    ['<form><input aria-label=Name><button>Go</button></form>', { press: ['Go'], fields: ['Name'] }],
    ['<a href="#">Open</a><a href="#top">Up</a><h2 id=x>X</h2><a href="#x">To X</a><a href="#/cart">Cart</a>', { press: ['Open'], links: ['Cart'] }],
    ['<ul><li role=menuitem><a href=/b>B</a></li></ul>', { links: ['B'] }],
    ['<div id=h></div><script>h.attachShadow({mode:"open"}).innerHTML="<a href=/s>In a shadow</a><button>Deep</button>"</script>', { press: ['Deep'], links: ['In a shadow'] }],
    ['<x-app id=c style="display:block;width:90px;height:30px"></x-app><script>c.attachShadow({mode:"closed"}).innerHTML="<button>Hidden</button>"</script>', { blind: ['the part <x-app>'] }],
    ['<canvas width=1200 height=700></canvas>', { blind: ['a drawing that fills the page'] }],
    ['<a href=/logout>Log out</a>', { logOut: true }]
  ] as const) {
    const l = newLedger()
    sawPage(l, await (await open(html)).see())
    const got = names(l) as Record<string, string[]>
    for (const k of new Set([...Object.keys(rest), ...Object.keys(got)])) expect(Array.isArray(got[k]) ? [...got[k]].sort() : got[k], `${html} ${k}`).toEqual(Array.isArray(rest[k]) ? [...rest[k]].sort() : rest[k])
  }
})
it('a press counts for that button on that page, not for its words', async () => {
  const p = await open('<h1>Step one</h1><button onclick="document.querySelector(\'h1\').textContent=\'Step two\'">Next</button><button>Next</button><button id=c onclick="textContent=\'Likes \'+(+textContent.slice(6)+1)">Likes 1</button>')
  const l = newLedger()
  const press = async (sel: string): Promise<void> => {
    const t = await p.at(sel)
    await p.js(`document.querySelector(${JSON.stringify(sel)}).click()`)
    const now = await p.see()
    sawPage(l, now)
    wasTried(l, t, now)
  }
  sawPage(l, await p.see())
  await press('#c')
  // The same button, with another number.
  expect(restOf(l).press).toEqual(['Next'])
  await press('button')
  // The next step has a "Next" of its own.
  expect(restOf(l).press).toEqual(['Next'])
  await press('button')
  await press('button:nth-of-type(2)')
  expect(restOf(l).press).toEqual([])
  sawPage(l, { ...(await p.see()), page: 'http://shop.example/b?key=1' })
  expect(restOf(l).press).toEqual(['Next on /b', 'Likes 2 on /b'])
})
it('a field is filled in when what stands in it changed, and nothing of it is told', async () => {
  const p = await open('<input aria-label=Name value=x><input aria-label=City>')
  const l = newLedger()
  const was = await p.see()
  sawPage(l, was)
  await p.js("document.querySelector('input').value = 'Test Person'")
  const now = await p.see()
  wasFilled(l, was, now)
  expect(restOf(l).fields).toEqual(['City'])
  expect(JSON.stringify(now)).not.toContain('Test Person')
})
it('what an answer and a console line mean', () => {
  const kind = (o: object): string | undefined => answerFault({ url: 'http://127.0.0.1:3000/api/x?key=SECRET', type: 'xhr', method: 'GET', own: true, ...o })?.kind
  expect(kind({ status: 200 })).toBeUndefined()
  for (const type of ['xhr', 'script', 'image', 'other']) expect(kind({ status: 500, type }), type).toBe('data')
  expect(kind({ status: 503, url: 'https://api.shop.example/x', own: false })).toBe('data')
  expect([kind({ status: 404, type: 'script' }), kind({ status: 401 }), kind({ status: 404, type: 'mainFrame' })]).toEqual(['data', 'maybe', 'page'])
  expect([kind({ status: 404, url: 'http://127.0.0.1:3000/favicon.ico', type: 'other' }), kind({ status: 404, type: 'image' }), kind({ error: 'net::ERR_ABORTED' }), kind({ error: 'net::ERR_BLOCKED_BY_CLIENT' })]).toEqual([undefined, undefined, undefined, undefined])
  expect(kind({ error: 'net::ERR_CONNECTION_REFUSED' })).toBe('data')
  expect(JSON.stringify(answerFault({ url: 'http://127.0.0.1:3000/api/x?key=SECRET', type: 'xhr', method: 'GET', own: true, status: 500 }))).not.toContain('SECRET')
  expect([consoleFault('Uncaught ReferenceError: x')?.kind, consoleFault('Uncaught (in promise) x')?.kind, consoleFault('Could not save')?.kind, consoleFault('Failed to load resource: 500')]).toEqual(['script', 'script', 'console', null])
  expect(consoleFault('Uncaught at http://a.example/x?key=SECRET')?.says).not.toContain('SECRET')
})
