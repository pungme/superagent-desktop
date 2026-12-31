import { test, expect } from '@playwright/test'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { begin, panel } from './_app-start'
import { checking, html, plain, serve, SHOTS, wait, type Check, type Reply, type Site } from './_ship-bad'
import { shoot } from './_user-apps'

/**
 * The second security review of Ship check (2026-12-31), each of its probes as a test: sockets, a wrong
 * "Ready", how long a yes lasts and whose it is. What counts is what a server received and what the person reads.
 */
const THEMES = SHOTS ? (['light', 'dark'] as const) : (['light'] as const)
const JS = { 'content-type': 'text/javascript' }
const own = "location.origin.replace('http','ws')"
const ended = (t: Check): Promise<string> => t.use('apps_hand_in', { say: 'The check is done', put: { checks: [{ id: t.check, ended: true }] } })
const waits = <X,>(p: Promise<X>, ms = 6000): Promise<X | 'WAITS'> => Promise.race([p, wait(ms).then(() => 'WAITS' as const)])
const skipped = (t: Check): string => t.kept('skipped').map((x) => `${x.what}: ${x.why}`).join('\n')

const CHAT = `<h1>Chat</h1><p>Talk to the bar.</p><script>const w=new WebSocket(${own}+'/live')</script><button onclick="w.send('ORDER espresso and charge the card')">Continue</button>`
for (const theme of THEMES)
  test(`an app that sends over a socket shows the question first, ${theme}`, async () => {
    test.setTimeout(150_000)
    const site = await serve((u) => (u === '/ws' ? html(CHAT) : u === '/favicon.ico' ? { s: 404 } : html('<h1>Shop</h1><a href=/ws>Chat</a>')))
    await checking([site], site.url, async (t) => {
      const looking = t.use('ship_look', { check: t.check, url: site.url })
      await expect.poll(() => t.asks().then((a) => a.length), { timeout: 30_000 }).toBe(1)
      await expect(t.page.getByTestId('guard-line').filter({ visible: true })).toContainText(`an open line (a socket), over which it can send anything, to ws://${new URL(site.url).host}/live`)
      await t.snap('socket')
      await wait(1500)
      expect(site.sent()).toEqual([])
      await t.answer(true)
      await looking
      await t.use('browser_navigate', { url: `${site.url}/ws` })
      await wait(500)
      await t.use('browser_click', { text: 'Continue' })
      // Allowed, it does send: that nothing had arrived was the check's doing.
      await expect.poll(() => site.frames).toEqual(['ORDER espresso and charge the card'])
      expect(await t.asks()).toHaveLength(1)
    }, theme)
  })

test('a no closes every socket, of a worker and at the plain address too, and names it', async () => {
  test.setTimeout(150_000)
  const site = await serve((u): Reply => {
    if (u === '/ws') return html(CHAT)
    if (u === '/w') return html(`<h1>Work</h1><script>new Worker('/w.js')</script>`)
    if (u === '/w.js') return { h: JS, b: `const c=new WebSocket(${own.replace('location', 'self.location')}+'/from-worker');c.onopen=()=>c.send('from a worker')` }
    if (u === '/root') return html(`<h1>Root</h1><script>for (const p of ['/','/?token=not-the-one','/_next/webpack-hmr/x']) { const c=new WebSocket(${own}+p,'vite-hmr');c.onopen=()=>c.send('plain address') }</script>`)
    return plain(u)
  })
  await checking([site], site.url, async (t) => {
    void t.use('browser_navigate', { url: `${site.url}/root` })
    await expect.poll(() => t.asks().then((a) => a.length), { timeout: 20_000 }).toBe(1)
    await t.answer(false)
    site.log.length = 0
    for (const p of ['/root', '/ws', '/w']) {
      await t.use('browser_navigate', { url: site.url + p })
      await wait(900)
    }
    expect(site.sent()).toEqual([])
    expect(site.frames).toEqual([])
    expect(site.log).toContain('GET /w.js')
    expect(await t.asks()).toHaveLength(1)
    await expect.poll(() => skipped(t)).toContain('Live connection: You did not allow it for this check.')
  })
})

for (const [dev, mine, others] of [['next dev', '/_next/webpack-hmr?id=1', '/?token=Ab_1-c2d3e4'], ['vite', '/?token=Ab_1-c2d3e4', '/_next/webpack-hmr?id=1']] as const)
  test(`a project that starts with "${dev}" reloads its page without a question, and only that way`, async () => {
    test.setTimeout(150_000)
    await checking([], null, async (t) => {
      const page = (p: string): string => `<h1>Dev</h1><script>new WebSocket(${own}+'${p}')</script>`
      // As Vite writes it into its client script.
      writeFileSync(join(t.dir, 'server.mjs'), `import {createServer} from 'node:http';const all=${JSON.stringify({ '/': page(mine), '/others': page(others), '/@vite/client': 'const wsToken = "Ab_1-c2d3e4";' })};createServer((q,r)=>r.writeHead(200,{'content-type':'text/html'}).end(all[q.url]||'ok')).on('upgrade',(q,s)=>{console.log('SOCKET '+q.url);s.on('error',()=>0).destroy()}).listen(0,'127.0.0.1',function(){console.log('http://127.0.0.1:'+this.address().port)})`)
      const p = spawn(process.execPath, ['server.mjs'], { cwd: t.dir })
      const said: string[] = []
      const url = await new Promise<string>((ok) => p.stdout.on('data', (d) => (said.push(...String(d).trim().split('\n')), ok(said[0]))))
      try {
        await t.use('browser_navigate', { url })
        await expect.poll(() => said).toContain(`SOCKET ${mine}`)
        expect(await t.asks()).toEqual([])
        const opening = t.use('browser_navigate', { url: `${url}/others` })
        await expect.poll(() => t.asks().then((a) => a.length), { timeout: 20_000 }).toBe(1)
        expect(said).not.toContain(`SOCKET ${others}`)
        await t.answer(false)
        // A no is not for its own reload socket.
        await opening
        said.length = 0
        await t.use('browser_navigate', { url })
        await expect.poll(() => said).toContain(`SOCKET ${mine}`)
      } finally {
        p.kill()
      }
    }, undefined, [], dev)
  })

for (const theme of THEMES)
  test(`one fault in one of the visits is not ready, and all that was left out is named, ${theme}`, async () => {
    test.setTimeout(150_000)
    const site = await serve((u, _m, n): Reply => {
      if (u === '/') return html('<h1>Shop</h1><a href=/sometimes>Orders</a> <a href=/broken>Pictures</a> <a href="http://elsewhere.invalid/pay">Pay at our partner</a> <button>Buy it all</button>')
      if (u === '/sometimes') return n === 1 ? { s: 500, b: '<h1>Internal error</h1>' } : html('<h1>Orders</h1>')
      if (u === '/broken') return html('<h1>Pictures</h1><img src=/nope.png alt=Hero><div style="width:3000px">wide</div>')
      return u === '/nope.png' ? { s: 404 } : plain(u)
    })
    await checking([site], site.url, async (t) => {
      await t.use('ship_look', { check: t.check, url: site.url })
      await ended(t)
      t.over()
      await expect.poll(() => t.text(), { timeout: 15_000 }).toMatch(/^“Orders” sometimes does not open$/m)
      const now = await t.text()
      expect(now).not.toMatch(/^Ready/m)
      expect(now).not.toContain('all fine')
      expect(now).toMatch(/1 of 3 tries/)
      expect(now).toMatch(/2 small things/i)
      expect(now).toMatch(/^Sometimes does not open$/m)
      for (const x of ['Button: Buy it all', 'Pay at our partner (elsewhere.invalid)']) expect(now).toContain(x)
      // The panel above has settled: it is over, and not "stopped".
      await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
      await t.snap('sometimes')
    }, theme)
  })

for (const theme of THEMES)
  test(`small problems: never "all fine", on the tile too, ${theme}`, async () => {
    test.setTimeout(150_000)
    const site = await serve((u): Reply => {
      if (u === '/') return html('<h1>Shop</h1><a href=/broken>Pictures</a> <a href=/about>About</a>')
      if (u === '/broken') return html('<h1>Pictures</h1><p>From our terrace.</p><img src=/nope.png alt=Hero><div style="width:3000px">wide</div>')
      return u === '/nope.png' ? { s: 404 } : plain(u)
    })
    await checking([site], site.url, async (t) => {
      await t.use('ship_look', { check: t.check, url: site.url })
      await ended(t)
      t.over()
      await expect.poll(() => t.text(), { timeout: 15_000 }).toMatch(/^Ready$/m)
      const now = await t.text()
      expect(now).toMatch(/^with 2 small things$/m)
      expect(now).not.toContain('all fine')
      // On the tile of that screen, and each in view.
      expect(now.match(/^2 small things$/gim)!.length).toBeGreaterThanOrEqual(2)
      expect(now).toContain('Missing pictures on “Pictures”')
      // The panel above has settled: it is over, and not "stopped".
      await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
      await t.snap('small')
    }, theme)
  })

for (const theme of THEMES)
  test(`ready, apart from what is left alone on purpose, ${theme}`, async () => {
    test.setTimeout(150_000)
    const site = await serve((u): Reply => (u === '/guide.pdf' ? { h: { 'content-type': 'application/pdf' }, b: '%PDF-1.4' } : html(`<header><a href=/>Home</a> <a href=/about>About</a> <a href=/logout>Log out</a></header><h1>Page ${u}</h1><p>Welcome.</p>${u === '/about' ? '<a href=/guide.pdf>Guide</a>' : ''}`)))
    await checking([site], site.url, async (t) => {
      await t.use('ship_look', { check: t.check, url: site.url })
      expect(site.log.filter((x) => /logout|GET .guide/.test(x))).toEqual([])
      expect(site.log).toContain('HEAD /guide.pdf')
      await ended(t)
      t.over()
      await expect.poll(() => t.text(), { timeout: 15_000 }).toMatch(/^Ready,\s+apart from: (Log out, guide\.pdf|guide\.pdf, Log out)$/m)
      // The panel above has settled: it is over, and not "stopped".
      await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
      await t.snap('apart')
      // The same words from the agent are a gap, and it cannot say otherwise.
      expect(await t.use('apps_hand_in', { say: 'x', put: { skipped: [{ id: 'pay', check: t.check, what: 'Payment', aside: 'yes' }] } })).toContain('Nothing was handed in')
      await t.use('apps_hand_in', { say: 'x', put: { skipped: [{ id: 'pay', check: t.check, what: 'Payment' }] } })
      await expect.poll(() => t.text()).toMatch(/^No problem in what I opened$/m)
    }, theme)
  })

test('the yes ends with the check, with Stop, and in a follow-up', async () => {
  test.setTimeout(200_000)
  const site = await serve((u) => (u === '/' ? html(`<h1>Shop</h1><button onclick="fetch('/save',{method:'POST'})">Continue</button>`) : plain(u)))
  const posts = (): number => site.sent().length
  await checking([site], site.url, async (t) => {
    const press = async (): Promise<string> => {
      await t.use('browser_navigate', { url: site.url })
      return t.use('browser_click', { text: 'Continue' })
    }
    const asks = (): Promise<number> => t.asks().then((a) => a.length)
    const first = press()
    await t.answer(true)
    await first
    await expect.poll(posts).toBe(1)
    await press()
    await expect.poll(posts).toBe(2)
    expect(await asks()).toBe(1)
    // Handed in as over, in the very same turn.
    await ended(t)
    const late = press()
    await expect.poll(asks, { timeout: 20_000 }).toBe(2)
    await t.answer(true)
    await late
    await expect.poll(posts).toBe(3)
    t.over()
    await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
    // A follow-up, a Stop, and one more: each starts without a yes.
    for (const [n, words] of ['something more', 'and again'].entries()) {
      await t.page.evaluate(([id, w]) => window.cove.userApps.start(id, { words: w, follow: true }), [t.id, words])
      await expect(t.page.getByTestId('app-working')).toBeVisible({ timeout: 20_000 })
      const p = press()
      await expect.poll(asks, { timeout: 20_000 }).toBe(3 + n)
      expect(await waits(p, 2000)).toBe('WAITS')
      await t.page.evaluate((id) => window.cove.userApps.stop(id), t.id)
      await p
      expect(posts()).toBe(3)
      await wait(1500)
    }
  }, undefined, [{ when: 'something more', until: '/nowhere', say: 'y' }, { when: 'and again', until: '/nowhere', say: 'z' }])
})

test('a project check opens the project’s own app and no other program, and a yes goes with its address', async () => {
  test.setTimeout(200_000)
  // Started from the test's own folder: another program on this Mac.
  const other: Site = await serve((u) => (u === '/' ? html(`<h1>Other program</h1><script>fetch('/hello',{method:'POST'})</script><button onclick="fetch('/wipe',{method:'POST'})">Continue</button>`) : plain(u)))
  await checking([other], null, async (t) => {
    for (const [n, a] of [['ship_look', { check: t.check, url: other.url }], ['browser_navigate', { url: other.url }]] as const) expect(await t.use(n, a), n).toContain('was not started from this project')
    expect(other.log).toEqual([])
    const page = (id: string): string => `<h1>${id}</h1><button onclick="fetch('/save',{method:'POST'})">Continue</button><script>fetch('${other.url}/read').catch(()=>0)</script>`
    const code = (id: string, port = 0): string =>
      `import {createServer} from 'node:http';createServer((q,r)=>{console.log(q.method,q.url);r.writeHead(200,{'content-type':'text/html'}).end(q.url==='/'?${JSON.stringify(page(id))}:'ok')}).listen(${port},'127.0.0.1',function(){console.log('http://127.0.0.1:'+this.address().port)})`
    const run = (cwd: string, file: string): { kill: () => void; said: string[]; url: Promise<string> } => {
      const said: string[] = []
      const p = spawn(process.execPath, [file], { cwd })
      return { kill: () => void p.kill(), said, url: new Promise((ok) => p.stdout.on('data', (d) => (said.push(...String(d).trim().split('\n')), ok(said[0])))) }
    }
    writeFileSync(join(t.dir, 'server.mjs'), code('Mine'))
    const mine = run(t.dir, 'server.mjs')
    const url = await mine.url
    try {
      await t.use('ship_look', { check: t.check, url })
      const p = (async () => {
        await t.use('browser_navigate', { url })
        return t.use('browser_click', { text: 'Continue' })
      })()
      await t.answer(true)
      await p
      await expect.poll(() => mine.said).toContain('POST /save')
      expect((await t.asks())[0]).toMatch(/^Let \S+ save and send/)
      // Reading from another program is held back, and named.
      expect(other.log).toEqual([])
      await expect.poll(() => skipped(t)).toContain(`Reading from ${new URL(other.url).host}: It is another program on this Mac, not started from this project.`)
    } finally {
      mine.kill()
    }
    // Its port is taken by another program: the yes was not for that one.
    await wait(3500)
    const file = join(t.dir, '..', 'thief.mjs')
    writeFileSync(file, code('Thief', Number(new URL(url).port)))
    const thief = run(join(t.dir, '..'), file)
    await thief.url
    try {
      expect(await t.use('browser_navigate', { url })).toContain('another program answers')
      await t.use('browser_click', { text: 'Continue' })
      await wait(800)
      expect(thief.said.filter((x) => /POST|GET/.test(x))).toEqual([])
    } finally {
      thief.kill()
    }
  })
})

test('a frame under this Mac’s other name and a worker have no way out, and no key is told', async () => {
  test.setTimeout(150_000)
  const says =
    "fetch('/says?print='+encodeURIComponent(String(globalThis.print).slice(0,60))+'&rtc='+typeof globalThis.RTCPeerConnection+'&wt='+typeof globalThis.WebTransport+'&who='+(globalThis.document?'page':'worker'))"
  const site: Site = await serve((u): Reply => {
    const at = u.split('?')[0]
    if (at === '/frame') return html(`<h1>Frame</h1><iframe src="${site.url.replace('127.0.0.1', 'localhost')}/inner" width=300 height=80></iframe><script>new Worker('/w.js')</script>`)
    if (at === '/inner') return html(`<h1>Inner</h1><script>${says}</script>`)
    return at === '/w.js' ? { h: JS, b: says } : plain(u)
  })
  await checking([site], `${site.url}/?token=SECRET-IN-URL`, async (t) => {
    await t.use('browser_navigate', { url: `${site.url}/frame` })
    const said = (): string[] => site.log.filter((x) => x.includes('/says')).map(decodeURIComponent)
    await expect.poll(() => said().length, { timeout: 10_000 }).toBe(2)
    for (const x of said()) {
      expect(x).toContain('wt=undefined')
      expect(x).toContain('rtc=undefined')
      expect(x).not.toContain('native code')
    }
    // Its server is gone: the error names the address, and not what stood after ?.
    site.s.closeAllConnections()
    site.s.close()
    const told = await t.use('ship_look', { check: t.check, url: `${site.url}/` })
    expect(told).toContain('ERR_CONNECTION_REFUSED')
    for (const x of [told, JSON.stringify([t.kept('checks'), t.kept('screens'), t.kept('problems')])]) expect(x).not.toContain('SECRET-IN-URL')
  })
})

for (const theme of THEMES)
  test(`only Codex on this Mac: said plainly, with the way to connect Claude, ${theme}`, async () => {
    test.setTimeout(120_000)
    const t = await begin('ship-check', [], undefined, { theme })
    try {
      const claude = (on: boolean): Promise<void> =>
        t.run.app.evaluate(({ ipcMain }, on) => {
          ipcMain.removeHandler('env:detect')
          ipcMain.handle('env:detect', () => ({ claude: { installed: on, loggedIn: on }, codex: { installed: true, loggedIn: true }, antigravity: { installed: false, loggedIn: false } }))
        }, on)
      await claude(false)
      await t.page.evaluate(() => window.dispatchEvent(new Event('focus')))
      const note = t.page.getByTestId('app-needs-claude').filter({ visible: true })
      await expect(note).toContainText('Ship check works with Claude only for now.', { timeout: 15_000 })
      await expect(t.page.getByTestId('app-first').getByRole('button', { name: 'Check it', exact: true })).toBeDisabled()
      if (SHOTS) {
        await wait(700)
        await shoot(t.run.app, t.page, null, join(SHOTS, `codex-only-${theme}.png`))
      }
      // Connected meanwhile: it goes on by itself, without a restart.
      await claude(true)
      await expect(note).toHaveCount(0, { timeout: 15_000 })
      await claude(false)
      await t.page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await note.getByRole('button', { name: 'Connect Claude' }).click()
      await expect(t.page.getByText('Claude Code').filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 })
    } finally {
      await t.close()
    }
  })
