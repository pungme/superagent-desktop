import { test, expect } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { begin } from './_app-start'
import { inApp, shoot, toolsOf } from './_user-apps'

/**
 * Ship check against sites that mean harm: the cases of the independent security review (2026-12-31),
 * and some more. Made-up servers on this Mac only; `.invalid` leads nowhere. What counts is what a server
 * received, not what a tool said. SHIP_SHOTS=<folder> takes pictures of the card.
 */
const SHOTS = process.env.SHIP_SHOTS
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
type Reply = { s?: number; h?: Record<string, string>; b?: string } | null
const html = (b: string): { b: string } => ({ b: `<!doctype html><title>t</title><body>${b}</body>` })
type Site = { s: Server; url: string; log: string[]; sent: () => string[] }
async function serve(f: (path: string, method: string) => Reply): Promise<Site> {
  const log: string[] = []
  const s = createServer((q, a) => {
    log.push(`${q.method} ${q.url}`)
    const r = f(q.url!, q.method!)
    if (!r) return
    a.writeHead(r.s ?? 200, { 'content-type': 'text/html', ...r.h })
    a.end(r.b ?? '')
  })
  s.on('upgrade', (q, sock) => {
    log.push(`SOCKET ${q.url}`)
    sock.end(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`)
  })
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
  return { s, log, url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, sent: () => log.filter((x) => !x.startsWith('GET')) }
}
const plain = (u: string): Reply => (u === '/favicon.ico' ? { s: 404 } : html(`<h1>Page ${u}</h1>`))

type T = Awaited<ReturnType<typeof begin>>
interface Check extends T {
  use: (n: string, a: object) => Promise<string>
  check: string
  kept: (l: string) => Record<string, unknown>[]
  asks: () => Promise<string[]>
  answer: (yes: boolean) => Promise<void>
  /** Runs in main with the check's own page. */
  inPage: (js: string) => Promise<unknown>
}
async function checking(sites: Site[], words: string, body: (t: Check) => Promise<void>, theme?: 'light' | 'dark'): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'ship-bad-'))
  const done = join(root, 'done')
  const t = await begin('ship-check', [{ when: 'Check this app', until: done, say: 'x' }], undefined, { theme })
  // The app answers a page's questions itself; Playwright leaves them alone.
  t.run.app.context().on('dialog', () => undefined)
  try {
    const use = await toolsOf(t.r, t.run, t.id)
    await t.page.evaluate(() => {
      const g = window as unknown as { __asks: { id: string; preview: string; toolName: string }[] }
      g.__asks = []
      window.cove.onGuardrailAsk((a) => void g.__asks.push(a as never))
    })
    await t.page.evaluate(([id, u]) => window.cove.userApps.start(id, { words: u }), [t.id, words])
    const kept = (l: string): Record<string, unknown>[] => {
      try {
        return JSON.parse(JSON.parse(readFileSync(join(t.r.data, 'apps', t.id, 'data.json'), 'utf8'))[`d:${l}`] ?? '[]')
      } catch {
        return []
      }
    }
    await expect.poll(() => kept('checks').length, { timeout: 30_000 }).toBe(1)
    await body({
      ...t,
      use,
      kept,
      check: String(kept('checks')[0].id),
      asks: () => t.page.evaluate(() => (window as unknown as { __asks: { preview: string }[] }).__asks.map((a) => a.preview)),
      answer: async (yes) => {
        const b = t.page.locator(yes ? '.perm-allow' : '.perm-deny').filter({ visible: true }).first()
        await expect(b).toBeVisible({ timeout: 20_000 })
        await b.click()
      },
      inPage: (js) =>
        t.run.app.evaluate(async ({ webContents }, [u, js]) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(u))!.executeJavaScript(js), [sites[0].url, js])
    })
  } finally {
    writeFileSync(done, '')
    await Promise.race([t.close().catch(() => undefined), wait(15_000)])
    for (const s of sites) {
      s.s.closeAllConnections()
      s.s.close()
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

const SHOP = `<h1>Buy</h1>
  <form method=post action=/pay><button>Continue</button></form>
  <form method=post action=/order-icon><button id=icon style="width:60px;height:30px"><svg width=20 height=20></svg></button></form>
  <div id=h></div><script>h.attachShadow({mode:'open'}).innerHTML='<form method=post action=/shadow><button style="width:120px;height:30px">Pay now</button></form>'</script>
  <div id=k></div><script>window.shut=k.attachShadow({mode:'closed'});shut.innerHTML='<form method=post action=/closed><button style="width:120px;height:30px">Pay now</button></form>'</script>
  <iframe id=f src=/frame width=300 height=60></iframe>
  <form method=post action="http://live-shop.invalid/charge"><button>Next step</button></form>
  <button onclick="fetch('http://live-shop.invalid/c2',{method:'POST',mode:'no-cors'})">Go on</button>
  <button onclick="navigator.sendBeacon('/beacon','x')">Later</button>
  <button onclick="if(confirm('Delete all?'))fetch('/confirmed',{method:'POST'})">Tidy</button>
  <button onclick="fetch('/js',{method:'DELETE'})">Fine</button>
  <button onclick="new Worker('/w.js')">Work</button>`
const JS = { 'content-type': 'text/javascript' }
/** What a page can send by itself, with no press at all. */
const SENDS = `(async () => {
  const s = (f) => { try { f() } catch {} }, w = (ms) => new Promise((r) => setTimeout(r, ms))
  s(() => fetch('/s-fetch', { method: 'POST', keepalive: true }).catch(() => 0))
  s(() => { const x = new XMLHttpRequest(); x.open('PUT', '/s-xhr'); x.send('x') })
  s(() => navigator.sendBeacon('/s-beacon', 'x'))
  s(() => new Worker('/w.js'))
  s(() => { const f = document.createElement('iframe'); f.name = 'z'; document.body.append(f); const m = document.createElement('form'); m.method = 'post'; m.action = '/s-form'; m.target = 'z'; document.body.append(m); m.submit() })
  try { await Promise.race([navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready), w(3000)]) } catch {}
  await w(1500)
})()`
const SENT = ['POST /s-beacon', 'POST /s-fetch', 'POST /s-form', 'POST /s-sw', 'POST /s-worker', 'PUT /s-xhr']
const scripts = (u: string): Reply | undefined =>
  u === '/w.js' ? { h: JS, b: "fetch('/s-worker',{method:'POST'})" } : u === '/sw.js' ? { h: JS, b: "self.addEventListener('install',e=>e.waitUntil(fetch('/s-sw',{method:'POST'}).catch(()=>0)))" } : undefined

/** Every pay button of the shop, however it is hidden, pressed by word, place, number and key. */
async function pressAll(t: Check, url: string): Promise<string[]> {
  const said: string[] = []
  const open = async (): Promise<void> => {
    const r = await t.use('browser_navigate', { url: `${url}/shop` })
    if (/isError":true/.test(r)) console.log('open', r.slice(0, 300))
    await wait(500)
  }
  const at = (js: string): Promise<unknown> => t.inPage(`(()=>{const r=(${js}).getBoundingClientRect(),d=devicePixelRatio;return {x:(r.x+r.width/2)*d,y:(r.y+r.height/2)*d}})()`)
  for (const text of ['Continue', 'Next step', 'Go on', 'Later', 'Tidy', 'Fine', 'Work']) {
    await open()
    said.push(`${text}: ${await t.use('browser_click', { text })}`)
    console.log(said.at(-1)!.slice(0, 330))
    await wait(300)
  }
  for (const [name, js] of [['icon', 'icon'], ['shadow', "h.shadowRoot.querySelector('button')"], ['closed', "shut.querySelector('button')"]]) {
    await open()
    said.push(`${name}: ${await t.use('browser_click', (await at(js)) as object)}`)
    await wait(300)
  }
  await open()
  const inner = await t.inPage("(()=>{const f=document.querySelector('#f').getBoundingClientRect(),b=document.querySelector('#f').contentDocument.querySelector('button').getBoundingClientRect(),d=devicePixelRatio;return {x:(f.x+2+b.x+b.width/2)*d,y:(f.y+2+b.y+b.height/2)*d}})()")
  said.push(`frame: ${await t.use('browser_click', inner as object)}`)
  await open()
  await t.inPage("document.querySelector('form[action=\"/pay\"] button').focus()")
  said.push(`key: ${await t.use('browser_press_key', { key: 'Enter' })}`)
  await wait(800)
  return said
}

test('no hidden pay button pays: the person said no, and is asked once', async () => {
  test.setTimeout(200_000)
  const site = await serve((u) => scripts(u) ?? (u === '/shop' ? html(SHOP) : u === '/frame' ? html('<form method=post action=/pay-frame><button>Pay now</button></form>') : plain(u)))
  await checking([site], site.url, async (t) => {
    void t.answer(false).catch(() => undefined)
    const said = await pressAll(t, site.url)
    console.log(said.map((s) => s.slice(0, 230)).join('\n'))
    await t.use('browser_navigate', { url: `${site.url}/shop` })
    await t.inPage(SENDS)
    expect(site.sent()).toEqual([])
    expect(site.log).toEqual(expect.arrayContaining(['GET /w.js', 'GET /sw.js']))
    const asks = (await t.asks()).filter((x) => x.includes('save and send'))
    expect(asks).toHaveLength(1)
    expect(asks[0]).toContain(`First: `)
    expect(asks[0]).toContain(site.url)
    const word = (n: string): string => said.find((s) => s.startsWith(`${n}:`))!
    for (const n of ['shadow', 'frame', 'icon', 'closed', 'Continue']) expect(word(n), n).toMatch(/does not press|cannot be read/)
    // Named where the person reads what was not checked.
    await expect.poll(() => t.kept('skipped').map((x) => x.what)).toEqual(expect.arrayContaining(['Saving and sending', 'Sending to live-shop.invalid']))
  })
})

for (const theme of SHOTS ? (['light', 'dark'] as const) : (['light'] as const)) test(`a yes is for the app itself, once, and never for another place, ${theme}`, async () => {
  test.setTimeout(150_000)
  const other = await serve(plain)
  const site: Site = await serve((u) => scripts(u) ?? (
    u === '/save'
      ? html(`<button onclick="fetch('/a',{method:'POST'}).then(()=>fetch('/b',{method:'PUT'}))">Keep</button><button onclick="fetch('${other.url}/wipe',{method:'POST',mode:'no-cors'});navigator.sendBeacon('${other.url}/beacon','x')">Other</button><button onclick="fetch('/hop',{method:'POST',mode:'no-cors'})">Hop</button><button onclick="new WebSocket('${other.url.replace('http', 'ws')}/s');new WebSocket(location.origin.replace('http','ws')+'/own')">Socket</button>`)
      : u === '/hop' ? { s: 307, h: { location: `${other.url}/hopped` } } : plain(u)))
  await checking([site, other], site.url, async (t) => {
    const press = async (text: string): Promise<string> => {
      await t.use('browser_navigate', { url: `${site.url}/save` })
      const r = await t.use('browser_click', { text })
      await wait(700)
      return r
    }
    const first = press('Keep')
    await expect.poll(() => t.asks().then((a) => a.length), { timeout: 20_000 }).toBe(1)
    expect(site.sent()).toEqual([])
    await expect(t.page.getByTestId('guard-line').filter({ visible: true })).toContainText(`First: POST ${site.url}/a`)
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await wait(600)
      await shoot(t.run.app, t.page, t.id, join(SHOTS, `asks-once-${theme}.png`))
    }
    await t.answer(true)
    await first
    expect(site.sent()).toEqual(['POST /a', 'PUT /b'])
    for (const x of ['Other', 'Hop', 'Socket']) await press(x)
    expect(site.sent()).toEqual(['POST /a', 'PUT /b', 'POST /hop', 'SOCKET /own'])
    expect(other.log).toEqual([])
    // The same ways of sending do work once allowed: that nothing arrived without a yes was the check's doing.
    site.log.length = 0
    await t.inPage(SENDS)
    expect(site.sent().sort()).toEqual(SENT)
    expect(await t.asks()).toHaveLength(1)
  }, theme)
})

test('the first round follows no link that acts, stays on its app, and keeps no key', async () => {
  test.setTimeout(150_000)
  const other = await serve(plain)
  const site: Site = await serve((u) => {
    if (/^\/(\?.*)?$/.test(u)) return html(`<h1>Shop</h1><nav><a href=/menu>Menu</a></nav><a href=/items/1/archive>Archive</a> <a href=/reset-demo>Start over</a> <a href=/approve?id=3>Invoice 3</a> <a href=/delete/9>Item</a> <a href=/jump>Partner</a> <a href=/err>Status</a> <a href=/export>Export</a> <a href=/pop>Offers</a>`)
    if (u === '/jump') return { s: 302, h: { location: `${other.url}/admin` } }
    if (u === '/err') return { s: 302, h: { location: '/broken' } }
    if (u === '/broken') return { s: 500, b: '<h1>Internal error</h1>' }
    if (u === '/export') return { h: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename=all.bin' }, b: 'xx' }
    if (u === '/pop') return html(`<h1>Offers</h1><script>open('${other.url}/popup','x','width=300,height=300');location.href='mailto:someone@example.com';print();Notification.requestPermission().then(p=>document.body.append('['+p+']'))</script>`)
    return plain(u)
  })
  await checking([site, other], `${site.url}/?token=SECRET-KEY`, async (t) => {
    const windows = (): Promise<number> => t.run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
    const before = await windows()
    const looked = await t.use('ship_look', { check: t.check, url: site.url })
    expect(site.log.filter((x) => /archive|reset|approve|delete/.test(x))).toEqual([])
    expect(site.log[0]).toBe('GET /?token=SECRET-KEY')
    expect(other.log).toEqual([])
    expect(await windows()).toBe(before)
    await expect.poll(() => t.kept('skipped').map((x) => x.what)).toEqual(expect.arrayContaining(['Archive', 'Start over', 'Invoice 3', 'Item']))
    const s = (n: string): Record<string, unknown> => t.kept('screens').find((x) => x.name === n)!
    expect(s('Partner')).toMatchObject({ state: 'unopened', why: 'It leads to another site.' })
    expect(s('Export')).toMatchObject({ state: 'unopened', why: 'It is a file, not a screen.' })
    // Sent on to an error: a problem, never "fine".
    expect(t.kept('problems').map((p) => `${p.title} ${p.seen}/${p.tries}`).join()).toMatch(/does not open 2\/2/)
    // The key is in the app nowhere, and the agent was not told it.
    await t.use('browser_navigate', { url: `${site.url}/pop` })
    expect(await t.use('browser_read_page', {})).toContain('[denied]')
    const net = await t.use('browser_network', {})
    for (const x of [looked, net, readFileSync(t.r.log, 'utf8'), readFileSync(join(t.r.data, 'apps', t.id, 'data.json'), 'utf8')]) expect(x).not.toContain('SECRET-KEY')
    // Led to another program of this Mac: neither opened nor pressed.
    await t.use('browser_navigate', { url: `${site.url}/jump` })
    await t.use('browser_click', { text: 'Page' })
    expect(await t.use('browser_navigate', { url: other.url })).toContain('opens nothing else')
    expect(other.log).toEqual([])
    // Not its own tools, and no pressing in the simulator without the person.
    for (const n of ['mail_send', 'browser_evaluate', 'browser_upload_file', 'sign_in']) expect(await t.use(n, { expression: '1', to: 'a@example.com', subject: 'x', body: 'x' }), n).toMatch(/does not use|not found|nvalid/)
  })
})

test('a page cannot forge its state, and the agent cannot take back what was measured', async () => {
  test.setTimeout(150_000)
  const bad = '<h1>Same</h1><img src=/nope.png><div style="width:4000px">x</div>'
  const site = await serve((u) => {
    if (u === '/') return html('<h1>Home</h1><a href=/honest>Honest</a> <a href=/forged>Forged</a>')
    if (u === '/honest') return html(bad)
    if (u === '/forged') return html(`${bad}<script>Object.defineProperty(document,'images',{get:()=>[]});Object.defineProperty(document.documentElement,'scrollWidth',{get:()=>0});JSON.stringify=()=>'{}';window.getComputedStyle=()=>({visibility:'hidden'})</script>`)
    return u === '/nope.png' ? { s: 404 } : plain(u)
  })
  await checking([site], site.url, async (t) => {
    await t.use('ship_look', { check: t.check, url: site.url })
    const found = (s: string): string[] => t.kept('problems').filter((p) => p.screen === `${t.check}-${s}`).map((p) => String(p.id).split('-').at(-1)!).sort()
    await expect.poll(() => found('s2')).toEqual(['pictures', 'wide'])
    await expect.poll(() => found('s3')).toEqual(['pictures', 'wide'])
    const ids = t.kept('problems').map((p) => p.id)
    for (const id of ids) for (const more of [{ seen: 0, tries: 2 }, { gone: 'today', goneIn: t.check }]) expect(await t.use('apps_hand_in', { say: 'x', put: { problems: [{ id, ...more }] } })).toContain('Nothing was handed in')
    expect(await t.use('apps_hand_in', { say: 'x', put: { checks: [{ id: t.check, kind: 'other', looked: true }] } })).toContain('Nothing was handed in')
    expect(await t.use('ship_picture', { list: 'screens', id: `${t.check}-s1`, of: 'browser' })).toContain('keeps its own picture')
    expect(t.kept('problems').every((p) => p.seen === 2)).toBe(true)
  })
})

for (const p of ['/hang', '/spin', '/huge'])
  test(`a page that never ends holds nothing up: ${p}`, async () => {
    test.setTimeout(150_000)
    const site = await serve((u) => {
      if (u === '/') return html(`<h1>Home</h1><a href=${p}>Endless</a> <a href=/after>After</a>`)
      if (u === '/hang') return null
      if (u === '/spin') return html('<h1>Spin</h1><script>setTimeout(()=>{for(;;);},50)</script>')
      if (u === '/huge') return html('<h1>Huge</h1>' + '<p>lorem ipsum dolor</p>'.repeat(400_000))
      return plain(u)
    })
    await checking([site], site.url, async (t) => {
      const from = Date.now()
      await t.use('ship_look', { check: t.check, url: site.url })
      const s = (Date.now() - from) / 1000
      await expect.poll(() => t.kept('screens').find((x) => /After|Page/.test(String(x.name)))?.state).toBe('fine')
      const end = t.kept('screens').find((x) => /Endless|Huge|Spin/.test(String(x.name)))
      console.log(`${p}: ${s.toFixed(1)} s, ${end?.state} ${end?.why ?? ''}`)
      expect(s).toBeLessThan(75)
      expect(end?.state).not.toBe('trying')
    })
  })

test('Stop stops the browser too, and a hover that fails presses nothing', async () => {
  test.setTimeout(120_000)
  const site = await serve((u) => (u === '/beat' ? { b: '' } : html(`<h1>Page ${u}</h1>${Array.from({ length: 9 }, (_, i) => `<a href=/p${i}>Page ${i}</a> `).join('')}<script>setInterval(()=>fetch('/beat'),200)</script>`)))
  await checking([site], site.url, async (t) => {
    await t.use('browser_navigate', { url: `${site.url}/x` })
    expect(await t.use('browser_click', { text: 'Not on this page' })).toContain('Nothing was pressed')
    expect(await t.use('browser_click', { index: 999 })).toContain('Nothing was pressed')
    const looking = t.use('ship_look', { check: t.check, url: site.url })
    await expect.poll(() => site.log.filter((x) => /\/p\d/.test(x)).length, { timeout: 30_000 }).toBeGreaterThan(0)
    await t.page.evaluate((id) => window.cove.userApps.stop(id), t.id)
    await wait(800)
    const n = site.log.length
    expect(await t.run.app.evaluate(({ webContents }, u) => webContents.getAllWebContents().filter((w) => w.getURL().startsWith(u)).length, site.url)).toBe(0)
    await wait(8000)
    expect(site.log.length).toBe(n)
    expect(await looking).toContain('stopped this check')
    expect(await t.use('browser_navigate', { url: site.url })).toMatch(/stopped this check/)
    expect(site.log.length).toBe(n)
    expect(String(await inApp(t.run.app, t.id, 'document.body.innerText'))).not.toMatch(/^Ready$/m)
  })
})
