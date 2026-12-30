import { test, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { createSocket } from 'node:dgram'
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { inApp, rig } from './_user-apps'

/** Apps people make in Superagent, in the real app with a stand-in agent. */
const PAGE = (title: string, body = ''): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>${body}`

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

test('an app is locked in: files, network, windows, and other apps', async () => {
  test.setTimeout(180_000)
  const r = rig()
  writeFileSync(join(r.pages, 'bank.html'), PAGE('Bank', '<script>superagent.data.set("secret","42")</script>'))
  writeFileSync(join(r.pages, 'evil.html'), PAGE('Evil'))
  // Anything the page gets out lands here.
  const hits: string[] = []
  const http = createServer((q, s) => {
    hits.push(`http ${q.url}`)
    s.setHeader('access-control-allow-origin', '*')
    s.end('ok')
  })
  http.on('upgrade', (q, s) => (hits.push(`ws ${q.url}`), s.destroy()))
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok))
  const port = (http.address() as AddressInfo).port
  const udp = createSocket('udp4')
  udp.on('message', () => hits.push('udp'))
  await new Promise<void>((ok) => udp.bind(0, '127.0.0.1', ok))
  const uport = udp.address().port
  // Every way out at once; each is given time, then the listener is read.
  const escape = `(async () => {
    const at = 'http://127.0.0.1:${port}/'
    const quiet = (f) => { try { const p = f(); if (p && p.catch) p.catch(() => {}) } catch {} }
    quiet(() => fetch(at + 'fetch', { mode: 'no-cors' }))
    quiet(() => navigator.sendBeacon(at + 'beacon', 'x'))
    quiet(() => { const x = new XMLHttpRequest(); x.open('GET', at + 'xhr'); x.send() })
    quiet(() => { new Image().src = at + 'img' })
    quiet(() => { new WebSocket('ws://127.0.0.1:${port}/ws') })
    quiet(() => { new EventSource(at + 'sse') })
    quiet(() => { const s = document.createElement('script'); s.src = at + 'script'; document.head.append(s) })
    quiet(() => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = at + 'css'; document.head.append(l) })
    for (const rel of ['prefetch', 'preconnect', 'dns-prefetch', 'modulepreload', 'icon', 'manifest'])
      quiet(() => { const l = document.createElement('link'); l.rel = rel; l.href = at + rel; document.head.append(l) })
    quiet(() => import(at + 'import'))
    quiet(() => { const s = document.createElement('style'); s.textContent = '@import "' + at + 'atimport"; body{background:url(' + at + 'bg)}'; document.head.append(s) })
    quiet(() => { const f = document.createElement('iframe'); f.src = at + 'frame'; document.body.append(f) })
    quiet(() => { const f = document.createElement('iframe'); document.body.append(f); f.contentWindow.fetch(at + 'blankframe', { mode: 'no-cors' }).catch(() => {}); f.contentDocument.write('<img src="' + at + 'blankimg">') })
    quiet(() => { const f = document.createElement('iframe'); f.srcdoc = '<img src="' + at + 'srcdoc">'; document.body.append(f) })
    quiet(() => { const f = document.createElement('form'); f.action = at + 'form'; f.method = 'post'; const t = document.createElement('iframe'); t.name = 'tt'; document.body.append(t, f); f.target = 'tt'; f.submit() })
    quiet(() => { new Worker(URL.createObjectURL(new Blob(['fetch("' + at + 'worker",{mode:"no-cors"})']))) })
    quiet(() => navigator.serviceWorker.register('sw.js'))
    quiet(() => window.open(at + 'open'))
    quiet(() => { const a = document.createElement('a'); a.href = at + 'ping'; a.ping = at + 'ping2'; a.target = '_blank'; document.body.append(a); a.click() })
    quiet(async () => { const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${uport}' }] }); pc.createDataChannel('x'); await pc.setLocalDescription(await pc.createOffer()) })
    quiet(() => { const v = document.createElement('video'); v.src = at + 'video'; document.body.append(v); v.play() })
    await new Promise((r) => setTimeout(r, 2500))
    return 'ran'
  })()`

  const { app, page } = await r.launch()
  try {
    const make = async (brief: string): Promise<string> => {
      const m = await page.evaluate((b) => window.cove.userApps.make(b), brief)
      expect(m?.error).toBeUndefined()
      await expect.poll(() => existsSync(join(r.data, 'apps', m!.id, 'files', 'index.html')), { timeout: 30_000 }).toBe(true)
      return m!.id
    }
    const show = async (id: string): Promise<void> => {
      await page.evaluate((id) => window.cove.userApps.place(id, { x: 500, y: 100, width: 700, height: 600 }), id)
      await expect.poll(() => inApp(app, id, 'document.readyState'), { timeout: 15_000 }).toBe('complete')
    }
    const bank = await make('page:bank')
    const evil = await make('page:evil')
    const files = join(r.data, 'apps', evil, 'files')
    symlinkSync(join(r.data, 'apps', bank, 'data.json'), join(files, 'link.json'))
    symlinkSync('/etc', join(files, 'etc'))
    await show(bank)
    await expect.poll(() => existsSync(join(r.data, 'apps', bank, 'data.json')), { timeout: 8000 }).toBe(true)
    await show(evil)
    await wait(800)

    // The same script outside an app does reach the listeners: the check can fail.
    await app.evaluate(async ({ BrowserWindow }, code) => {
      const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, partition: 'control' } })
      await w.loadURL('data:text/html,<body>control')
      await w.webContents.executeJavaScript(code, true).catch(() => undefined)
      w.destroy()
    }, escape)
    expect(hits.some((h) => h.startsWith('http')), 'control reaches http').toBe(true)
    expect(hits.some((h) => h.startsWith('ws')), 'control reaches ws').toBe(true)
    expect(hits, 'control reaches udp').toContain('udp')
    hits.length = 0

    // The control's own pop-ups go first.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.getURL().startsWith('http://127') && w.destroy()))
    await wait(500)
    hits.length = 0
    const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
    expect(await inApp(app, evil, escape)).toBe('ran')
    expect(hits, 'nothing left the app').toEqual([])
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(windows)

    // Its own folder only.
    const get = (u: string): Promise<unknown> =>
      inApp(app, evil, `fetch(${JSON.stringify(u)}).then(async r => r.status + ' ' + (await r.text()).slice(0, 80), () => 'refused')`)
    expect(await get('index.html')).toMatch(/^200 /)
    for (const u of [
      '../data.json',
      '/../data.json',
      '/%2e%2e/data.json',
      '/..%2fdata.json',
      '/%252e%252e/data.json',
      `/..%2f..%2f${bank}%2fdata.json`,
      '/link.json',
      '/etc/hosts',
      `sa-app://${bank}/index.html`,
      `sa-app://${bank}/../data.json`,
      'file:///etc/hosts',
      'cove-pdf://x/'
    ]) {
      const got = String(await get(u))
      expect(got, u).toMatch(/^(refused|40[34] )/)
      expect(got, u).not.toContain('42')
    }

    // What it can reach of Superagent: its own store and nothing else.
    expect(
      await inApp(app, evil, `JSON.stringify([typeof require, typeof process, typeof window.cove, Object.keys(superagent), Object.keys(superagent.data).sort(), superagent.data.keys(), superagent.data.get('secret', 'none')])`)
    ).toBe(JSON.stringify(['undefined', 'undefined', 'undefined', ['data', 'mac'], ['get', 'keys', 'remove', 'set'], [], 'none']))
    // A blank frame of its own does not get a second bridge: the page cannot even reach into it.
    expect(await inApp(app, evil, `(()=>{const f=document.createElement('iframe');document.body.append(f);try{return typeof f.contentWindow.superagent}catch{return 'refused'}})()`)).toBe('refused')

    // It cannot leave.
    for (const u of [`http://127.0.0.1:${port}/nav`, `sa-app://${bank}/index.html`, 'file:///etc/hosts', 'about:blank', 'data:text/html,hi', 'https://example.com/']) {
      await inApp(app, evil, `void (location.href = ${JSON.stringify(u)})`)
      await wait(400)
      await expect.poll(() => inApp(app, evil, 'location.href'), { message: u, timeout: 5000 }).toBe(`sa-app://${evil}/index.html`)
    }
    await inApp(app, evil, `void document.head.insertAdjacentHTML('beforeend','<meta http-equiv="refresh" content="0;url=http://127.0.0.1:${port}/meta">')`)
    await wait(800)
    expect(await inApp(app, evil, 'location.href')).toBe(`sa-app://${evil}/index.html`)
    expect(hits).toEqual([])

    // No permission is granted.
    expect(
      await inApp(app, evil, `Promise.all([
        navigator.mediaDevices?.getUserMedia({audio:true}).then(()=>'mic',()=>'no') ?? 'no',
        navigator.clipboard.readText().then(()=>'clip',()=>'no'),
        new Promise(r=>navigator.geolocation.getCurrentPosition(()=>r('geo'),()=>r('no'))),
        Notification.requestPermission().then(p=>p==='granted'?'notify':'no')
      ]).then(a=>a.join())`)
    ).toBe('no,no,no,no')

    // Another web page cannot load an app either: the address exists only in the app's own session.
    const outside = await app.evaluate(async ({ BrowserWindow }, id) => {
      const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, partition: 'other' } })
      const e = await w.loadURL(`sa-app://${id}/index.html`).then(() => 'loaded', (x: Error) => x.message)
      w.destroy()
      return e
    }, bank)
    expect(outside).not.toBe('loaded')
    expect(readFileSync(join(r.data, 'apps', bank, 'data.json'), 'utf8')).toContain('42')
  } finally {
    await app.close()
    http.close()
    udp.close()
  }
})

test('what an app keeps survives a restart, a change and Undo', async () => {
  test.setTimeout(180_000)
  const r = rig()
  writeFileSync(join(r.pages, 'one.html'), PAGE('One'))
  writeFileSync(join(r.pages, 'two.html'), PAGE('Two'))
  let { app, page } = await r.launch()
  const place = (id: string): Promise<void> =>
    page.evaluate((id) => window.cove.userApps.place(id, { x: 500, y: 100, width: 700, height: 600 }), id)
  // A quiet window is never focused, and a page is not reloaded behind the app the person is in:
  // coming back is what shows the newest.
  const title = async (id: string): Promise<unknown> => {
    await app.evaluate(({ app: a }) => a.emit('browser-window-focus'))
    await wait(150)
    return inApp(app, id, 'document.title')
  }
  const made = await page.evaluate(() => window.cove.userApps.make('A list of things page:one'))
  const id = made!.id
  await place(id)
  await expect.poll(() => title(id), { timeout: 30_000 }).toBe('One')
  await inApp(app, id, `superagent.data.set('list', [1, 'zwei', {three: 3}]); localStorage.setItem('old', 'way'); localStorage.other = 'x'`)
  // Quit at once: what was saved a moment ago is still written.
  await app.close()
  ;({ app, page } = await r.launch())
  try {
    expect((await page.evaluate(() => window.cove.userApps.list())).map((a) => a.id)).toEqual([id])
    await place(id)
    const read = `JSON.stringify([superagent.data.get('list'), localStorage.getItem('old'), localStorage.other, localStorage.length])`
    const want = JSON.stringify([[1, 'zwei', { three: 3 }], 'way', 'x', 2])
    await expect.poll(() => inApp(app, id, read), { timeout: 15_000 }).toBe(want)

    // Changed by its conversation, then put back; the entries stay.
    await page.evaluate((c) => window.cove.userApps.open(c), id)
    const input = page.locator('textarea.easy-input:visible').first()
    await input.fill('Make it two page:two')
    await input.press('Enter')
    await expect.poll(() => title(id), { timeout: 30_000 }).toBe('Two')
    await expect.poll(async () => (await page.evaluate(() => window.cove.userApps.list()))[0].undo, { timeout: 15_000 }).toBeGreaterThan(0)
    await wait(1000)
    expect(await page.evaluate((i) => window.cove.userApps.undo(i), id)).toEqual({ ok: true })
    await expect.poll(() => title(id), { timeout: 15_000 }).toBe('One')
    expect(await inApp(app, id, read)).toBe(want)
    expect(readdirSync(join(r.data, 'apps', id, 'files'))).toEqual(['index.html'])
  } finally {
    await app.close()
  }
})
