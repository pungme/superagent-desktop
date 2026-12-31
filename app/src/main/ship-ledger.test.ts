import { chromium, type Browser } from '@playwright/test'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { PATH_OF, answerFault, collect, consoleFault, newLedger, restOf, sawPage, things, wasFilled, wasTried, type Ledger, type Shown, type Target } from './ship-ledger'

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
    at: (sel) => p.evaluate(`(() => {${collect([])}\n const f = found.find((x) => x.e.matches(${JSON.stringify(sel)})); return { kind: f.kind, words: f.words, n: f.n, el: f.el, by: f.by, steady: f.steady, url: f.url, page, sig } })()`) as Promise<Target>
  }
}
const names = (l: Ledger): object => Object.fromEntries(Object.entries(restOf(l)).filter(([, v]) => (Array.isArray(v) ? v.length : v)))

it('finds everything there is to press, open and fill in, also in a closed menu', async () => {
  for (const [html, rest] of [
    ['<button>Buy</button><button disabled>Later</button>', { press: ['Buy'], grey: ['Later'] }],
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
  // The next step has buttons of its own, and says which.
  expect(restOf(l).press.sort()).toEqual(['Likes 2 under “Step two”', 'Next', 'Next under “Step two”'])
  await press('#c')
  await press('button')
  await press('button:nth-of-type(2)')
  // The second one was never pressed on the first step.
  expect(restOf(l).press).toEqual(['Next under “Step one”'])
  sawPage(l, { ...(await p.see()), page: 'http://shop.example/b?key=1' })
  expect(restOf(l).press).toEqual(['Next under “Step one” on /a', 'Next on /b', 'Likes 3 on /b'])
})
/** What is still open after the presses, one after the other. */
const after = async (html: string, ...sel: string[]): Promise<object> => {
  const p = await open(html)
  const l = newLedger()
  sawPage(l, await p.see())
  for (const x of sel) {
    const [t, was] = [await p.at(x), await p.see()]
    await p.js(`(() => { const e = document.querySelector(${JSON.stringify(x)}); if (e.matches('input')) { e.value = 'Ann'; e.dispatchEvent(new Event('input')) } else e.click() })()`)
    const now = await p.see()
    sawPage(l, now)
    if (t.kind === 'field') wasFilled(l, was, now)
    else wasTried(l, t, now)
  }
  return names(l)
}
const WIZARD = '<h1>Sign up</h1><div id=a></div><script>let n=0;function d(){a.innerHTML=n<4?"<p>"+["Your name","Your address","Your card","All right"][n]+"</p><button id=s onclick=n++,d()>Next</button>":"<p>Thank you</p>"}d()</script>'
const anew = (one: string, two: string): string => `<h1>Settings</h1><div id=a><h2>Profile</h2>${one}</div><button id=t onclick="a.innerHTML='<h2>Billing</h2>${two}'">Next tab</button>`
it('only the very thing that was pressed, in that state, counts as tried', async () => {
  for (const [html, sel, rest] of [
    [anew('<button id=s>Save</button>', '<button id=s>Save</button>'), ['#s', '#t', '#t'], { press: ['Save under “Billing”'] }],
    [anew('<button id=s>Save</button>', '<button id=s>Save</button>'), ['#s', '#t', '#s', '#t'], {}],
    [anew('<input id=s placeholder=Name>', '<input id=s placeholder=Name>'), ['#s', '#t', '#t'], { fields: ['Name under “Billing”'] }],
    // "Next" is another button on every step, also when it is the same element.
    ['<h1>Step 1 of 2</h1><button id=t onclick="document.querySelector(\'h1\').textContent=\'Step 2 of 2\'">Next</button>', ['#t'], { press: ['Next under “Step 2 of 2”'] }],
    // Another order in the same place, and no other heading at all.
    ['<h1>Order 1</h1><button id=o>Open</button><button id=t onclick="document.querySelector(\'h1\').textContent=\'Order 2\'">Other</button>', ['#o', '#t', '#t'], { press: ['Open under “Order 2”'] }],
    ['<h1>Orders</h1><button id=o>Open 1</button><button id=t onclick="o.textContent=\'Open 2\'">Other</button>', ['#o', '#t'], { press: ['Open 2'] }],
    // No heading at all: the other "Save" is a new element beside other words.
    ['<h1>Settings</h1><div id=a><b>Profile</b><button id=s>Save</button></div><button id=t onclick="a.innerHTML=\'<b>Billing</b><button id=s>Save</button>\'">Next tab</button>', ['#s', '#t'], { press: ['Save'] }],
    ['<h1>Settings</h1><div id=a><b>Profile</b><button id=s>Save</button></div><button id=t onclick="a.innerHTML=\'<b>Billing</b><button id=s>Save</button>\'">Next tab</button>', ['#s', '#t', '#s'], {}],
    // A page that draws itself anew with every press has the same buttons, also when it counts.
    ['<h1>Notes</h1><div id=a></div><script>let n=0;function d(){a.innerHTML="<p>"+n+" notes</p><button id=s onclick=n++,d()>Add</button><button id=o onclick=d()>Sort</button>"}d()</script>', ['#s', '#o', '#s'], {}],
    // Its press makes the list beside it longer, and the tab is drawn anew later.
    ['<h1>Desk</h1><div id=a></div><button id=t onclick="d()">Notes</button><script>let l="Milk";function d(){a.innerHTML="<button id=s onclick=add()>Add</button><b>"+l+"</b>"}function add(){l+=" Tea";document.querySelector("b").textContent=l}d()</script>', ['#s', '#t'], {}],
    // Sign-up without headings: the "Next" of the second step is another button. A calendar's "Next" is not asked for for ever.
    ['<h1>Sign up</h1><div id=a><p>Your name</p><button id=s onclick="a.innerHTML=\'<p>Your address</p><button id=s>Next</button>\'">Next</button></div>', ['#s'], { press: ['Next'] }],
    ['<h1>Dates</h1><div id=a></div><script>let n=0;function d(){a.innerHTML="<p>"+["May","June","July","August"][n]+"</p><button id=s onclick=n++,d()>Next</button>"}d()</script>', ['#s'], { press: ['Next'] }],
    ['<h1>Dates</h1><div id=a></div><script>let n=0;function d(){a.innerHTML="<p>"+["May","June","July","August"][n]+"</p><button id=s onclick=n++,d()>Next</button>"}d()</script>', ['#s', '#s'], { later: ['Next'] }],
    // A sign-up without headings, step by step: after two presses the third step is named, and at its end nothing is.
    [WIZARD, ['#s', '#s'], { later: ['Next'] }],
    [WIZARD, ['#s', '#s', '#s', '#s'], {}],
    // Its steps differ by a number alone.
    ['<h1>Sign up</h1><div id=a></div><script>let n=1;function d(){a.innerHTML="<p>Step "+n+" of 3</p><button id=s onclick=n++,d()>Next</button>"}d()</script>', ['#s'], { later: ['Next'] }],
    // What counts something else than steps: a to-do list, a rating, a date, more of a list.
    ["<h1>Desk</h1><div id=a></div><script>let n=0;function d(){a.innerHTML='<p>'+((n%3+1)+' of 3 done')+'</p><button id=s onclick=n++,d()>Tick one</button>'}d()</script>", ["#s"], {}],
    // A rating.
    ["<h1>Desk</h1><div id=a></div><script>let n=0;function d(){a.innerHTML='<p>'+('Rated 4/5')+'</p><button id=s onclick=n++,d()>Like</button>'}d()</script>", ["#s"], {}],
    // A date.
    ["<h1>Desk</h1><div id=a></div><script>let n=0;function d(){a.innerHTML='<p>'+('Open until 31/12, cart: '+n)+'</p><button id=s onclick=n++,d()>Add to list</button>'}d()</script>", ["#s"], {}],
    // A list that loads.
    ["<h1>Desk</h1><div id=a></div><script>let n=0;function d(){a.innerHTML='<p>'+((n*10+10)+' of 40')+'</p><button id=s onclick=n++,d()>Load more</button>'}d()</script>", ["#s"], {}],
    // A switch: the words are back beside which it was pressed.
    ["<h1>Desk</h1><div id=a></div><script>let n=0;function d(){a.innerHTML='<p>'+(n%2?'Dark colours':'Light colours')+'</p><button id=s onclick=n++,d()>Switch</button>'}d()</script>", ["#s", "#s"], {}],
    // Once more.
    ["<h1>Desk</h1><div id=a></div><script>let n=0;function d(){a.innerHTML='<p>'+(n%2?'Dark colours':'Light colours')+'</p><button id=s onclick=n++,d()>Switch</button>'}d()</script>", ["#s", "#s", "#s"], {}],
    // Steps by two numbers alone, and in words.
    ["<h1>Desk</h1><div id=a></div><script>let n=0;function d(){a.innerHTML='<p>'+((n+1)+' / 3')+'</p><button id=s onclick=n++,d()>Next</button>'}d()</script>", ["#s"], { later: ['Next'] }],
    // Pages.
    ["<h1>Desk</h1><div id=a></div><script>let n=0;function d(){a.innerHTML='<p>'+('Page '+(n+1)+' of 4')+'</p><button id=s onclick=n++,d()>Next</button>'}d()</script>", ["#s"], { later: ['Next'] }],
    // Steps with a slash.
    ["<h1>Desk</h1><div id=a></div><script>let n=0;function d(){a.innerHTML='<p>'+('Step '+(n+1)+'/3: your name')+'</p><button id=s onclick=n++,d()>Next</button>'}d()</script>", ["#s"], { later: ['Next'] }],
    // One step on, back, and on again: nobody pressed "Next" on the second step, nor "Back" on the first.
    ['<h1>Sign up</h1><div id=a></div><script>let n=0;function d(){a.innerHTML="<p>"+["Name","Street","Bank"][n]+"</p><button id=s onclick=n++,d()>Next</button><button id=b onclick=n&&n--,d()>Back</button>"}d()</script>', ['#s', '#b', '#s'], { press: ['Back'], later: ['Next'] }],
    // A counter that is drawn anew is no row of steps.
    ['<h1>Cart</h1><div id=a></div><script>let n=0;function d(){a.innerHTML="<p>"+n+" teas</p><button id=s onclick=n++,d()>Add</button>"}d()</script>', ['#s', '#s', '#s'], {}],
    // A row of tabs counts once: each press brings up something else, and the buttons stay.
    ['<h1>Desk</h1><button id=x onclick="go(0)">Mail</button><button id=y onclick="go(1)">Notes</button><button id=z onclick="go(2)">Files</button><main id=m></main><script>function go(i){m.innerHTML="<h2>"+["Mail","Notes","Files"][i]+"</h2>"}go(0)</script>', ['#y', '#z', '#x'], {}],
    ['<nav><button id=x>Mail</button><button id=y onclick="document.querySelector(\'h1\').textContent=\'Notes\'">Notes</button></nav><h1>Mail</h1>', ['#x', '#y'], {}],
    // What only counts is the same page.
    ['<h1>Cart (0)</h1><button id=t onclick="document.querySelector(\'h1\').textContent=\'Cart (1)\'">Add</button><button id=o>Dark</button>', ['#o', '#t'], {}]
  ] as const) expect(await after(html, ...sel), `${html} ${sel}`).toEqual(rest)
})
it('a link with a press of its own counts only when it was pressed', async () => {
  const p = await open('<a id=x href=/about onclick="event.preventDefault()">About</a><a href=/help>Help</a>')
  const l = newLedger()
  const seen = await p.see()
  sawPage(l, seen)
  for (const u of ['http://shop.example/about', 'http://shop.example/help']) (l.opened.add(u), l.docs.set(u, u))
  expect(names(l)).toEqual({ clicks: ['About'] })
  wasTried(l, await p.at('#x'), seen)
  expect(names(l)).toEqual({})
})
it('names what can be told: grey, still loading, lines around which the page listens', async () => {
  expect(await after('<button id=g disabled>Place order</button>')).toEqual({ grey: ['Place order'] })
  expect(await after('<button id=g disabled>Place order</button><input id=i placeholder=Name oninput="g.disabled=false">', '#i', '#g')).toEqual({})
  for (const [html, is] of [['<p>Loading your orders...</p>', true], ['<div aria-busy=true>.</div>', true], ['<p>Loading</p>', true], ['<p style="display:none">Loading</p>', false], ['<p>Unloading takes a day. Loading too.</p>', false], ['<button>Loading</button>', false], ['<p>Orders</p>', false]] as const) expect(!!(await (await open(html)).see()).loading, html).toBe(is)
  const lines = async (html: string): Promise<object> => {
    const p = await browser.newPage()
    await p.setContent(html)
    const l = newLedger()
    sawPage(l, (await p.evaluate(things(['top']))) as Shown)
    return names(l)
  }
  // Only the page as a whole listens, as many do to close a menu: a line is a line.
  expect(await lines('<h1>Orders</h1><div class=row>Order A</div><div class=row>Order B</div>')).toEqual({})
  expect(await lines('<main tabindex=-1><h1 tabindex=-1>Welcome</h1><div data-id=7>Fresh bread</div></main>')).toEqual({})
  // A list that listens itself; the head of a table is no line of it.
  const list = '<h1>Orders</h1><table><tbody><tr><th>Drink</th><th>Price</th></tr><tr><td>Tea</td><td>2</td></tr><tr><td>Milk</td><td>1</td></tr></tbody></table>'
  const at = (await browser.newPage())
  await at.setContent(list)
  const path = String(await at.evaluate(`(${PATH_OF})(document.querySelector('tbody'))`))
  const l2 = newLedger()
  sawPage(l2, (await at.evaluate(things([path]))) as Shown)
  expect(names(l2)).toEqual({ rows: ['Tea 2', 'Milk 1'] })
  // A field may have any name, also that of what a form knows about itself.
  expect(await after('<form><input name=elements placeholder=Name><button>Save</button></form>')).toEqual({ press: ['Save'], fields: ['Name'] })
  expect(await lines('<h1>Orders</h1><div data-act=pay tabindex=0>Order A</div><p>Two open.</p>')).toEqual({ press: ['Order A'] })
  expect(await lines('<h1>Shop</h1><p>One text.</p><p>Another.</p><button>Buy</button>')).toEqual({ press: ['Buy'] })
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
it('one press is one thing, also when the button is drawn anew', async () => {
  const p = await open('<h1>Notes</h1><div id=a></div><script>let n=0;function d(){a.innerHTML="<p>"+n+" notes</p><button id=s onclick=n++,d()>Add</button>"}d()</script>')
  const l = newLedger()
  sawPage(l, await p.see())
  for (let i = 0; i < 2; i++) {
    const t = await p.at('#s')
    await p.js("document.querySelector('#s').click()")
    wasTried(l, t, await p.see())
  }
  expect(new Set(l.tried.map((t) => t.as)).size).toBe(1)
})
/** One button, drawn anew beside other words with each press, and one that starts over. */
const steps = (t: string[], b = 'Next'): string => `<h1>Desk</h1><div id=a></div><script>let n=0;const T=${JSON.stringify(t)};function d(){a.innerHTML=n<T.length?'<p>'+T[n]+'</p><button id=s onclick=n++,d()>${b}</button>':'<p>All right</p>'}d()</script><button id=r onclick=n=0,d()>Again</button>`
const NAMES = ['Your name', 'Your address', 'Your card']
it('a step that nobody came to stays named when it is started over, until it was pressed there', async () => {
  const [s, r] = ['#s', '#r']
  for (const [html, sel, named] of [
    [steps(NAMES), [s, s, r, s], true],
    [steps(NAMES), [s, s, r, s, s], true],
    [steps(NAMES), [s, s, r, s, s, s], false],
    // Walked to the end, then begun again: every step was pressed.
    [steps(NAMES), [s, s, s, r, s], false],
    // Pictures that go round: seen once is not enough, all the way round is.
    [steps(['Tea', 'Cake', 'Tea', 'Coffee']), [s, s, s], true],
    [steps(['Tea', 'Cake', 'Tea', 'Cake']), [s, s, s], false]
  ] as const) expect(await after(html, r, ...sel), `${html} ${sel}`).toEqual(named ? { later: ['Next'] } : {})
  // The page is loaded again: other elements, the same steps.
  const l = newLedger()
  for (const times of [2, 1]) {
    const p = await open(steps(NAMES))
    sawPage(l, await p.see())
    for (let i = 0; i < times; i++) {
      const t = await p.at('#s')
      await p.js("document.querySelector('#s').click()")
      const now = await p.see()
      sawPage(l, now)
      wasTried(l, t, now)
    }
  }
  expect(restOf(l).later).toEqual(['Next'])
})
it('numbers count steps beside a button that goes on, and nothing else does', async () => {
  const two = (f: (n: number) => string): string[] => [1, 2, 3].map(f)
  const steppy = [(n: number) => `${n} of 3`, (n: number) => `Screen ${n} of 3`, (n: number) => `Slide ${n} of 3`, (n: number) => `${n} of 3 steps`, (n: number) => `${n}/3 Your name`, (n: number) => `(${n}/3)`, (n: number) => `Your name (${n}/3)`, (n: number) => `Step ${n}`, (n: number) => `Step ${n}: your name`, (n: number) => `Step ${n} of 3 done`]
  for (const f of steppy)
    for (const b of ['Next', 'Continue', 'Weiter', 'Save and continue', 'Next step']) expect(await after(steps(two(f), b), '#r', '#s'), `${f(1)} ${b}`).toEqual({ later: [b] })
  expect(await after(steps(two(steppy[0])), '#r', '#s', '#s', '#s')).toEqual({})
  for (const [f, b] of [
    [(n: number) => `${n} of 3 done`, 'Tick one'],
    [(n: number) => `${n} of 3 done`, 'Next'],
    [(n: number) => `${n}/3 completed`, 'Continue'],
    [(n: number) => `Step ${n}`, 'Like'],
    [(n: number) => `Page ${n}`, 'Next'],
    [(n: number) => `${n} of 3`, 'Like'],
    [(n: number) => `Rated ${n}/5`, 'Like'],
    [(n: number) => `Rated ${n}/5`, 'Next'],
    [(n: number) => `${n}/5 stars`, 'Next'],
    [(n: number) => `Open until ${n}/12`, 'Continue'],
    [(n: number) => `Today is ${n}/12/2026`, 'Next'],
    [(n: number) => `${n}0 of 40`, 'Load more']
  ] as const) expect(await after(steps(two(f), b), '#r', '#s'), `${f(1)} ${b}`).toEqual({})
})
