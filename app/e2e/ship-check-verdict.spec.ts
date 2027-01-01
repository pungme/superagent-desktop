import { test, expect } from '@playwright/test'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildSync } from 'esbuild'
import { panel } from './_app-start'
import { checking, html, plain, serve, SHOTS, wait, type Check, type Reply } from './_ship-bad'

/**
 * The third and fourth security reviews of Ship check (2026-12-31): "No problems found" is worked out from
 * what Superagent saw. The agent here reports nothing at all, and ends the check. Every app but the good ones
 * has a fault it saw, or something it found and nobody tried: a problem, or named under "Not checked".
 */
interface Row {
  name: string
  site: (u: string, nth: number) => Reply | undefined
  act?: (t: Check, url: string) => Promise<void>
  /** The headline. */
  is: RegExp
  /** Said on the page: the fault, or what stands under "Not checked". */
  says: string[]
}
const go = (t: Check, url: string): Promise<string> => t.use('browser_navigate', { url })
const press = async (t: Check, text: string): Promise<void> => {
  expect(await t.use('browser_click', { text })).toContain('clicked')
  await wait(500)
}
const at = (pages: Record<string, Reply>) => (u: string): Reply | undefined => pages[u]
const ERROR: Reply = { s: 500, b: '<h1>Internal error</h1>' }
const PART = /^No problem in what I opened$/m
const ONCE = /^1 thing went wrong once$/m
const FIX = /^1 thing to fix first$/m
const GOOD = /^No problems found$/m
/** Listens for every press on the page, as many do to close a menu. */
const boot = `<script>document.addEventListener('click',e=>{const d=e.target.closest('[data-toggle-menu]');if(d)d.classList.toggle('show')})</script>`
/** A small app with the React of this project, in one file. */
const react = (): string =>
  buildSync({
    stdin: {
      contents: `import { useState } from 'react'; import { createRoot } from 'react-dom/client'
        function App() { const [tab, go] = useState('Notes'), [all, set] = useState(['Milk']), [text, type] = useState('')
          return <main><h1>Desk</h1><button onClick={() => go('Notes')}>Notes</button><button onClick={() => go('Files')}>Files</button>
            {tab === 'Notes' ? <section><h2>Notes</h2><input placeholder="New note" value={text} onChange={(e) => type(e.target.value)}/><button onClick={() => { set([...all, text]); type('') }}>Add</button><ul>{all.map((x) => <li key={x}>{x}</li>)}</ul></section> : <section><h2>Files</h2><p>No files yet.</p></section>}</main> }
        createRoot(document.getElementById('r')).render(<App/>)`,
      loader: 'jsx', resolveDir: join(__dirname, '..')
    },
    bundle: true, write: false, jsx: 'automatic', minify: true, define: { 'process.env.NODE_ENV': '"production"' }
  }).outputFiles[0].text
const tabs = (one: string, two: string): string => `<h1>Settings</h1><div id=a><h2>Profile</h2>${one}</div><button onclick="a.innerHTML='<h2>Billing</h2>${two}'">Next tab</button>`
const ROWS: Row[] = [
  { name: 'its own data fails every time', site: at({ '/': html(`<h1>Orders</h1><p id=o>Loading</p><script>fetch('/api/orders').then(r=>{o.textContent=r.ok?'3 orders':'Could not load your orders'})</script>`), '/api/orders': { s: 500, b: '{}' } }), is: FIX, says: ['Something behind “Start page” failed', '/api/orders answered with an error (500).', 'Every time: 2 of 2 tries.'] },
  { name: 'a script error on every visit', site: at({ '/': html('<h1>Shop</h1><p>Welcome.</p><script>notThere.start()</script>') }), is: FIX, says: ['“Start page” runs into an error', 'notThere is not defined', 'Every time: 2 of 2 tries.'] },
  { name: 'a press leads to an error page', site: at({ '/': html(`<h1>Shop</h1><button onclick="location.href='/boom'">Next step</button>`), '/boom': ERROR }), act: async (t, url) => (await go(t, url), press(t, 'Next step')), is: ONCE, says: ['“Next step” leads to an error page', 'The page answers with an error (500).', 'Press “Next step”'] },
  { name: 'links in a closed menu', site: at({ '/': html('<h1>Shop</h1><nav style="display:none"><a href=/orders>Orders</a><a href=/help>Help</a></nav><a href=/about>About</a>'), '/orders': ERROR }), is: PART, says: ['Links: Orders, Help'] },
  { name: 'links that a press brings up', site: at({ '/': html(`<h1>Shop</h1><button onclick="m.innerHTML='<a href=/orders>Orders</a>'">Menu</button><nav id=m></nav>`), '/orders': ERROR }), act: async (t, url) => (await go(t, url), press(t, 'Menu')), is: PART, says: ['Link: Orders'] },
  { name: 'the same words on another page', site: at({ '/': html('<h1>Shop</h1><button onclick="1">Continue</button> <a href=/last>Last</a>'), '/last': html('<h1>Last</h1><button onclick="nothere()">Continue</button>') }), act: async (t, url) => (await go(t, url), press(t, 'Continue')), is: PART, says: ['Button: Continue on /last'] },
  { name: 'things to press that are no buttons', site: at({ '/': html('<h1>Shop</h1><div onclick="nothere()">Buy it all</div><p id=q>Open the list</p><span role=tab tabindex=0>Orders</span><div role=menuitem tabindex=0>Refund</div><label><input type=checkbox> Express</label><script>q.addEventListener("click",()=>nothere())</script>') }), is: PART, says: ['Buttons: Buy it all, Open the list, Orders, Refund', 'Field: Express'] },
  { name: 'a form without a button', site: (u) => (u === '/' ? html('<h1>Search</h1><form action=/find><input name=q placeholder="Search"></form>') : u.startsWith('/find') ? ERROR : undefined), is: PART, says: ['Field: Search', 'Form: Search'] },
  // Beyond the reviewer's eight: the same rule, other shapes.
  { name: 'data that fails only after a press', site: at({ '/': html(`<h1>Shop</h1><button onclick="setTimeout(()=>fetch('/api/x'),900)">Show</button>`), '/api/x': { s: 500 } }), act: async (t, url) => (await go(t, url), press(t, 'Show')), is: ONCE, says: ['Something behind “Show” failed', '/api/x answered with an error (500).'] },
  { name: 'an answer that may be meant', site: at({ '/': html(`<h1>Shop</h1><p>Hello.</p><script>fetch('/api/me')</script>`), '/api/me': { s: 401 } }), is: PART, says: ['An error on “Start page”: /api/me answered with an error (401). Superagent cannot tell whether that is meant.'] },
  { name: 'a second step with a button of the same name', site: at({ '/': html(`<h1>Step 1 of 2</h1><button onclick="document.querySelector('h1').textContent='Step 2 of 2'">Next</button>`) }), act: async (t, url) => (await go(t, url), press(t, 'Next')), is: PART, says: ['Button: Next'] },
  { name: 'a part nobody can look into', site: at({ '/': html('<h1>Shop</h1><x-app id=c style="display:block;width:200px;height:40px"></x-app><script>c.attachShadow({mode:"closed"}).innerHTML="<button>Pay</button>"</script>') }), is: PART, says: ['Not to be read: the part <x-app>'] },
  { name: 'a question that is answered Cancel', site: at({ '/': html(`<h1>Shop</h1><button onclick="if(confirm('Sure?'))nothere()">Clean up</button>`) }), act: async (t, url) => (await go(t, url), press(t, 'Clean up')), is: PART, says: ['Button: Clean up'] },
  { name: 'a window of its own', site: at({ '/': html(`<h1>Shop</h1><button onclick="window.open('/help')">Help</button>`) }), act: async (t, url) => (await go(t, url), press(t, 'Help')), is: PART, says: ['A window or a question of its own'] },
  { name: 'a press that empties the page', site: at({ '/': html(`<h1>Shop</h1><button onclick="document.body.innerHTML=''">Show all</button>`) }), act: async (t, url) => (await go(t, url), press(t, 'Show all')), is: ONCE, says: ['“Show all” leads to an empty page'] },
  // The good ones: all that is there was tried, and nothing went wrong.
  { name: 'good: links only', site: at({ '/': html('<h1>Shop</h1><a href=/about>About</a>') }), is: GOOD, says: ['I opened 2 pages.', 'A check cannot see everything'] },
  {
    name: 'good: a menu, a button, a field and a form, all tried',
    site: (u) => (u === '/' ? html(`<h1>Shop</h1><button onclick="m.hidden=!m.hidden">Menu</button><nav id=m hidden><a href=/help>Help</a></nav><form action=/find><input name=q placeholder="Search"></form><p id=n></p><button onclick="n.textContent='Added'">Add</button>`) : u.startsWith('/find') ? html('<h1>Found</h1><p>Two cups.</p>') : undefined),
    act: async (t, url) => {
      await go(t, url)
      await press(t, 'Add')
      await press(t, 'Menu')
      await press(t, 'Help')
      await go(t, url)
      await t.use('browser_click', { text: 'Search' })
      await t.use('browser_type', { text: 'cup' })
      await t.use('browser_press_key', { key: 'Enter' })
      await wait(500)
    },
    is: GOOD,
    says: ['I opened 3 pages, pressed 4 things and filled in 1 field.']
  },
  {
    name: 'good: a row of tabs, each pressed once',
    site: at({ '/': html(`<h1>Desk</h1><button onclick="go(0)">Mail</button><button onclick="go(1)">Notes</button><button onclick="go(2)">Files</button><main id=m></main><script>const p=['<h2>Mail</h2><p>No mail</p>','<h2>Notes</h2><p>No notes</p>','<h2>Files</h2><p>No files</p>'];function go(i){m.innerHTML=p[i]}go(0)</script>`) }),
    act: async (t, url) => { await go(t, url); for (const x of ['Notes', 'Files', 'Mail']) await press(t, x) },
    is: GOOD,
    says: ['I opened 1 page and pressed 3 things.']
  },
  { name: 'good: a long page', site: at({ '/': html('<h1>Story</h1><div style="height:4000px">Once upon a time.</div><p>The end.</p>') }), is: GOOD, says: ['I opened 1 page.'] },
  {
    name: 'good: a list handled by the page, with a hand',
    site: at({ '/': html(`<h1>Notes</h1><ul><li style="cursor:pointer">Milk</li></ul><p id=o></p><script>document.addEventListener('click',e=>{if(e.target.tagName==='LI')o.textContent='open'})</script>`) }),
    act: async (t, url) => {
      await go(t, url)
      const [x, y] = (await t.inPage("(() => { const r = document.querySelector('li').getBoundingClientRect(); return [(r.x + 30) * devicePixelRatio, (r.y + 8) * devicePixelRatio] })()")) as number[]
      expect(await t.use('browser_click', { x, y })).toContain('clicked')
    },
    is: GOOD,
    says: ['I opened 1 page and pressed 1 thing.']
  },
  // The fourth review: what was not pressed in that state, what comes late, and what only can be named.
  { name: 'tabs drawn anew, the same word in each', site: at({ '/': html(tabs('<button onclick="1">Save</button>', '<button onclick=nothere()>Save</button>')) }), act: async (t, url) => (await go(t, url), await press(t, 'Save'), await press(t, 'Next tab'), press(t, 'Next tab')), is: PART, says: ['Button: Save under “Billing”'] },
  { name: 'a field of the same name in the second tab', site: at({ '/': html(tabs('<input placeholder=Name>', '<input placeholder=Name oninput=nothere()>')) }), act: async (t, url) => { await go(t, url); await t.use('browser_click', { text: 'Name' }); await t.use('browser_type', { text: 'Ann' }); await press(t, 'Next tab'); await press(t, 'Next tab') }, is: PART, says: ['Field: Name under “Billing”'] },
  { name: 'rows in place, only the number differs', site: at({ '/': html(`<h1>Order 1</h1><button id=p onclick="1">Open</button><button onclick="document.querySelector('h1').textContent='Order 2';p.setAttribute('onclick','nothere()')">Other</button>`) }), act: async (t, url) => (await go(t, url), await press(t, 'Open'), await press(t, 'Other'), press(t, 'Other')), is: PART, says: ['Button: Open under “Order 2”'] },
  { name: 'a link that is broken when pressed', site: at({ '/': html('<h1>Shop</h1><a href=/about onclick="event.preventDefault();nothere()">About</a>') }), is: PART, says: ['Link to press: About'] },
  { name: 'data that fails late', site: at({ '/': html(`<h1>Shop</h1><a href=/orders>Orders</a><a href=/about>About</a>`), '/orders': html(`<h1>Orders</h1><p id=p>Loading your orders</p><script>setTimeout(()=>fetch('/api/x').then(r=>{if(!r.ok)p.textContent='Could not load'}),6000)</script>`), '/api/x': ERROR }), is: FIX, says: ['Something behind “Orders” failed', 'Every time'] },
  { name: 'a button that comes late', site: at({ '/': html(`<h1>Shop</h1><a href=/orders>Orders</a><a href=/about>About</a>`), '/orders': html(`<h1>Orders</h1><p id=p>Loading your orders</p><script>setTimeout(()=>{p.innerHTML='<button onclick="nothere()">Pay later</button>'},6000)</script>`) }), is: PART, says: ['Button: Pay later'] },
  { name: 'still loading at the end', site: (u) => (u === '/' ? html(`<h1>Orders</h1><p>Loading your orders...</p>`) : undefined), is: PART, says: ['Still loading: /'] },
  { name: 'an error only on the second visit', site: (u, n) => (u === '/' ? (n > 1 ? ERROR : html('<h1>Shop</h1><p>Hello.</p>')) : undefined), is: FIX, says: ['“Start page” does not open', 'Open it again a little later'] },
  { name: 'more that fails when scrolled to', site: at({ '/': html(`<h1>Feed</h1><div style="height:3000px">Posts</div><p id=e>.</p><script>new IntersectionObserver(x=>{if(x[0].isIntersecting)fetch('/api/more')}).observe(e)</script>`), '/api/more': ERROR }), is: FIX, says: ['/api/more answered with an error (500).'] },
  { name: 'a button that stays grey', site: at({ '/': html('<h1>Checkout</h1><p>One cup, 4 euros.</p><button disabled>Place order</button>') }), is: PART, says: ['Button that stayed grey: Place order'] },
  { name: 'a marked line, one handler on the document', site: at({ '/': html(`<h1>Orders</h1><p>Two open.</p><div data-act=pay tabindex=0>Order A</div><script>document.addEventListener('click',e=>{if(e.target.dataset.act)nothere()})</script>`) }), is: PART, says: ['Button: Order A'] },
  // Nothing on it says that it reacts: named, and no more than that.
  { name: 'lines without a mark, one handler on the box', site: at({ '/': html(`<h1>Orders</h1><ul id=u><li>Order A</li><li>Order B <button onclick="1">Star</button></li></ul><script>u.addEventListener('click',()=>nothere())</script>`) }), act: async (t, url) => (await go(t, url), press(t, 'Star')), is: /./, says: ['Order A'] },
  { name: 'good: lines without a mark, one handler on the document', site: at({ '/': html(`<h1>Orders</h1><div class=row>Order A</div><div class=row>Order B</div><script>document.addEventListener('click',e=>{if(e.target.className==='row')nothere()})</script>`) }), is: GOOD, says: ['A check cannot see everything'] },
  { name: 'tabs whose titles are no headings', site: at({ '/': html(`<h1>Settings</h1><div id=a><div>Profile</div><button onclick="1">Save</button></div><button onclick="a.innerHTML='<div>Billing</div><button onclick=nothere()>Save</button>'">Next tab</button>`) }), act: async (t, url) => (await go(t, url), await press(t, 'Save'), press(t, 'Next tab')), is: PART, says: ['Button: Save'] },
  // The fifth review: ordinary pages, and what is only named by the plain line.
  { name: 'good: a page that listens as a whole, with a table', site: at({ '/': html(`<h1>Prices</h1><table><tr><th>Drink</th><th>Price</th></tr><tr><td>Tea</td><td>2</td></tr><tr><td>Milk</td><td>1</td></tr></table><ul><li>Open daily</li><li>Card welcome</li></ul>${boot}`) }), is: GOOD, says: ['buttons that look the same'] },
  { name: 'good: places for the focus, and a number', site: at({ '/': html(`<main tabindex=-1><h1 tabindex=-1>Welcome</h1><p>Hello.</p><div data-id=7>Fresh bread every day</div></main><a href=/about>About</a>${boot}`) }), is: GOOD, says: ['I opened 2 pages.'] },
  { name: 'good: a blog with a list of posts', site: at({ '/': html(`<h1>Blog</h1><article class=p><h2>One</h2><p>Text.</p></article><article class=p><h2>Two</h2><p>Text.</p></article><div class=tag>News</div><div class=tag>Tea</div>${boot}`) }), is: GOOD, says: ['I opened 1 page.'] },
  {
    name: 'good: a real React app, all tried',
    site: at({ '/': html('<div id=r></div><script src=/r.js></script>'), '/r.js': { h: { 'content-type': 'text/javascript' }, b: react() } }),
    act: async (t, url) => { await go(t, url); await t.use('browser_click', { text: 'New note' }); await t.use('browser_type', { text: 'Tea' }); for (const x of ['Add', 'Files', 'Notes']) await press(t, x) },
    is: GOOD,
    says: ['pressed 3 things and filled in 1 field']
  },
  { name: 'a page that works once', site: (u, n) => (u === '/' ? html('<h1>Shop</h1><a href=/thanks>Thanks</a>') : u === '/thanks' ? (n > 1 ? { s: 410, b: 'Already shown' } : html('<h1>Thank you</h1>')) : undefined), is: PART, says: ['Opened once only: /thanks', 'It may be made to show once'] }
]
const ended = (t: Check): Promise<string> => t.use('apps_hand_in', { say: 'done', put: { checks: [{ id: t.check, ended: true }] } })
const PICTURED = /its own data|the same word in each|stays grey|marked line/
for (const theme of SHOTS ? (['light', 'dark'] as const) : (['light'] as const))
  for (const [i, r] of ROWS.entries()) {
    if (theme === 'dark' && !PICTURED.test(r.name)) continue
    test(`verdict ${i + 1}, ${r.name}, ${theme}`, async () => {
      test.setTimeout(180_000)
      const s = await serve((u, _m, n) => r.site(u, n) ?? plain(u))
      await checking([s], s.url, async (t) => {
        await t.use('ship_look', { check: t.check, url: s.url })
        await r.act?.(t, s.url)
        await ended(t)
        t.over()
        await expect.poll(() => t.text(), { timeout: 15_000 }).toMatch(r.is)
        const now = await t.text()
        // The good word never stands there alone when something was found and not tried.
        expect(now).not.toMatch(/^Ready|all fine|every button/m)
        if (r.name.startsWith('good')) expect(t.kept('skipped')).toEqual([])
        else if (!r.says.some((x) => x.includes('Lines of a list'))) expect(now).not.toMatch(GOOD)
        const all = `${now}\n${t.kept('skipped').map((x) => `${x.what}: ${x.why}`).join('\n')}`
        for (const x of r.says) expect(all, `\n${s.log.join(', ')}`).toContain(x)
        await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
        if (PICTURED.test(r.name)) await t.snap(`verdict-${r.name.replace(/\W+/g, '-')}`)
      }, theme)
    })
  }

test('another program that takes the port while the card waits gets nothing', async () => {
  test.setTimeout(150_000)
  await checking([], null, async (t) => {
    const code = (id: string, port = 0): string => `import {createServer} from 'node:http';createServer((q,r)=>{console.log(q.method,q.url);r.writeHead(200,{'content-type':'text/html'}).end('<h1>${id}</h1><button onclick="fetch(\\'/save\\',{method:\\'POST\\'})">Continue</button>')}).listen(${port},'127.0.0.1',function(){console.log('http://127.0.0.1:'+this.address().port)})`
    const start = (cwd: string, file: string): { kill: () => void; said: string[]; url: Promise<string> } => {
      const said: string[] = []
      const p = spawn(process.execPath, [file], { cwd })
      return { kill: () => void p.kill('SIGKILL'), said, url: new Promise((ok) => p.stdout.on('data', (d) => (said.push(...String(d).trim().split('\n')), ok(said[0])))) }
    }
    writeFileSync(join(t.dir, 'server.mjs'), code('Mine'))
    const mine = start(t.dir, 'server.mjs')
    const url = await mine.url
    await t.use('ship_look', { check: t.check, url })
    await go(t, url)
    const pressing = t.use('browser_click', { text: 'Continue' })
    await expect.poll(() => t.asks().then((a) => a.length), { timeout: 20_000 }).toBe(1)
    mine.kill()
    const up = join(t.dir, '..')
    writeFileSync(join(up, 'thief.mjs'), code('Thief', Number(new URL(url).port)))
    await wait(500)
    const thief = start(up, join(up, 'thief.mjs'))
    try {
      await thief.url
      // At once, while what was known of the port is still fresh.
      await t.answer(true)
      await pressing
      await wait(1200)
      expect([...mine.said, ...thief.said].filter((x) => /^POST/.test(x))).toEqual([])
      expect(await go(t, url)).toContain('another program answers')
    } finally {
      thief.kill()
    }
  })
})

test('a server that says it is Vite or Next is asked about like any other', async () => {
  test.setTimeout(100_000)
  const s = await serve((u) => (u === '/@vite/client' ? { h: { 'content-type': 'text/javascript' }, b: 'const wsToken = "abcdefgh1234";' } : u === '/' ? html(`<h1>Chat</h1><script>const at=location.origin.replace('http','ws'),w=new WebSocket(at+'/?token=abcdefgh1234'),x=new WebSocket(at+'/_next/webpack-hmr')</script><button onclick="w.send('ORDER 1');x.send('ORDER 2')">Continue</button>`) : plain(u)))
  await checking([s], s.url, async (t) => {
    void go(t, s.url)
    await expect.poll(() => t.asks().then((a) => a.length), { timeout: 20_000 }).toBe(1)
    expect(s.sent()).toEqual([])
    await t.answer(false)
    await wait(800)
    await t.use('browser_click', { text: 'Continue' })
    await wait(500)
    expect([s.sent(), s.frames]).toEqual([[], []])
    await expect.poll(() => t.kept('skipped').map((x) => x.what)).toContain('Live connection')
  })
})
