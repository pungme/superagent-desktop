import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, rig } from './_user-apps'

/**
 * No name look-up for an app: `<what it knows>.somebody.com` reaches that domain's name server
 * although nothing connects. A listener never sees it, so Chromium's own network log is read. The
 * same page in an ordinary window is the control: the log must show ITS names.
 * `.invalid` names only: they belong to nobody.
 */
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Every way known to make Chromium look a name up, from the page and from frames it makes. */
const tries = (tag: string): string => `(async () => {
  const h = (n) => n + '-${tag}.zzapps.invalid'
  const quiet = (f) => { try { const p = f(); if (p && p.catch) p.catch(() => {}) } catch {} }
  const links = (doc, n) => {
    for (const rel of ['dns-prefetch', 'preconnect', 'prefetch', 'preload', 'modulepreload', 'prerender'])
      quiet(() => { const l = doc.createElement('link'); l.rel = rel; l.as = 'script'; l.href = 'https://' + h(n + rel); doc.head.append(l) })
    quiet(() => doc.body.insertAdjacentHTML('beforeend', '<link rel=dns-prefetch href="//' + h(n + 'html') + '"><a href="https://' + h(n + 'anchor') + '">a</a>'))
  }
  const rtc = async (w, n) => {
    const PC = w.RTCPeerConnection || w.webkitRTCPeerConnection
    if (!PC) return
    const u = { username: 'u', credential: 'p' }
    const pc = new PC({ iceServers: [
      { urls: 'stun:' + h(n + 'stun') + ':3478' },
      { urls: 'turn:' + h(n + 'turn') + ':3478?transport=tcp', ...u },
      { urls: 'turns:' + h(n + 'turns') + ':443?transport=tcp', ...u } ] })
    pc.createDataChannel('x')
    const o = await pc.createOffer(); await pc.setLocalDescription(o)
    const b = new PC(); await b.setRemoteDescription(o)
    await pc.setRemoteDescription(await b.createAnswer())
    await pc.addIceCandidate({ candidate: 'candidate:1 1 udp 2122260223 ' + h(n + 'cand') + ' 9999 typ host', sdpMid: '0', sdpMLineIndex: 0 })
    window['keep' + n] = pc
  }
  const frame = (set) => { const f = document.createElement('iframe'); set && set(f); document.body.append(f); return f }
  links(document, 'page'); quiet(() => rtc(window, 'page'))
  // Frames it reaches into in the moment it makes them (refused to a sandboxed page: then nothing).
  quiet(() => { const f = frame(); links(f.contentDocument, 'blank'); return rtc(f.contentWindow, 'blank') })
  quiet(() => { const f = frame((f) => f.setAttribute('sandbox', 'allow-same-origin')); links(f.contentDocument, 'box'); return rtc(f.contentWindow, 'box') })
  quiet(() => { const f = frame(); f.contentDocument.write('<head><link rel=dns-prefetch href="//' + h('wrotehtml') + '"></head><body>x'); f.contentDocument.close(); return rtc(f.contentWindow, 'wrote') })
  quiet(() => { const f = frame(), g = f.contentDocument.createElement('iframe'); f.contentDocument.body.append(g); links(g.contentDocument, 'deep'); return rtc(g.contentWindow, 'deep') })
  const doc = frame((f) => { f.srcdoc = '<link rel=dns-prefetch href="//' + h('srcdochtml') + '"><body>x' })
  // Frames with a script of their own: some of these get a process of their own.
  const self = (n) => '<head><link rel=dns-prefetch href="//' + h(n + 'html') + '"></head><body><script>(' + (async (turn, cand) => {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'turn:' + turn + ':3478?transport=tcp', username: 'u', credential: 'p' }] })
    pc.createDataChannel('x'); const o = await pc.createOffer(); await pc.setLocalDescription(o)
    const b = new RTCPeerConnection(); await b.setRemoteDescription(o); await pc.setRemoteDescription(await b.createAnswer())
    await pc.addIceCandidate({ candidate: 'candidate:1 1 udp 2122260223 ' + cand + ' 9999 typ host', sdpMid: '0', sdpMLineIndex: 0 }); window.keep = pc
  }) + ')("' + h(n + 'turn') + '","' + h(n + 'cand') + '")<\\/script>'
  frame((f) => { f.srcdoc = self('ownsrcdoc') })
  frame((f) => { f.setAttribute('sandbox', 'allow-scripts'); f.srcdoc = self('ownbox') })
  frame((f) => { f.setAttribute('sandbox', 'allow-scripts allow-popups allow-forms'); f.srcdoc = self('ownboxmore') })
  frame((f) => { f.srcdoc = '<iframe sandbox="allow-scripts" srcdoc="' + self('innerbox').replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"></iframe>' })
  const late = frame(); late.setAttribute('sandbox', 'allow-scripts'); late.srcdoc = self('latebox')
  document.body.insertAdjacentHTML('beforeend', '<iframe sandbox="allow-scripts" srcdoc="' + self('htmlbox').replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"></iframe>')
  frame((f) => { f.setAttribute('sandbox', 'allow-scripts'); f.src = 'data:text/html,' + encodeURIComponent(self('ownboxdata')) })
  frame((f) => { f.src = 'data:text/html,' + encodeURIComponent(self('owndata')) })
  frame((f) => { f.src = URL.createObjectURL(new Blob([self('ownblob')], { type: 'text/html' })) })
  frame((f) => { f.setAttribute('sandbox', 'allow-scripts'); f.src = URL.createObjectURL(new Blob([self('ownboxblob')], { type: 'text/html' })) })
  quiet(() => { const s = document.createElement('script'); s.type = 'speculationrules'; s.textContent = JSON.stringify({ prefetch: [{ source: 'list', urls: ['https://' + h('spec')] }], prerender: [{ source: 'list', urls: ['https://' + h('specpre')] }] }); document.head.append(s) })
  quiet(() => fetch('https://' + h('fetch'))); quiet(() => new WebTransport('https://' + h('wt') + ':4433')); quiet(() => new WebSocket('wss://' + h('ws')))
  quiet(() => navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16), rpId: h('rp') } }))
  await new Promise((r) => setTimeout(r, 1500))
  quiet(() => { links(doc.contentDocument, 'srcdoc'); return rtc(doc.contentWindow, 'srcdoc') })
  await new Promise((r) => setTimeout(r, 3500))
  return 'ran'
})()`

/** What a page could still use, looked for in every kind of frame it can make. */
const LEFT = `(async () => {
  const found = []
  const look = (get, n) => {
    let w
    try { w = get(); void w.document } catch { return }
    for (const k of Object.getOwnPropertyNames(w)) if (/^(webkit)?RTC|^queryLocalFonts$/.test(k)) found.push(n + ':' + k)
    for (const [k, f] of [['print', w.print], ['execCommand', w.Document.prototype.execCommand]])
      if (w.Function.prototype.toString.call(f).includes('[native code]')) found.push(n + ':' + k)
  }
  const frame = (set, into = document) => { const f = into.createElement('iframe'); set && set(f); into.body.append(f); return f }
  const quiet = (f) => { try { return f() } catch {} }
  look(() => window, 'page')
  const a = frame(); look(() => a.contentWindow, 'blank')
  const b = frame((f) => f.setAttribute('sandbox', 'allow-same-origin')); look(() => b.contentWindow, 'box')
  const c = frame(); quiet(() => { c.contentDocument.write('<p>x'); c.contentDocument.close() }); look(() => c.contentWindow, 'wrote')
  const d = frame((f) => { f.srcdoc = 'x' }); look(() => d.contentWindow, 'srcdoc at once')
  quiet(() => { const e = frame(null, a.contentDocument); look(() => e.contentWindow, 'deep') })
  const j = frame((f) => { f.src = 'javascript:"x"' }); look(() => j.contentWindow, 'js')
  document.body.insertAdjacentHTML('beforeend', '<iframe id=parsed></iframe>'); look(() => document.getElementById('parsed').contentWindow, 'parsed')
  await new Promise((r) => setTimeout(r, 1000))
  look(() => d.contentWindow, 'srcdoc'); look(() => a.contentWindow, 'blank later'); look(() => j.contentWindow, 'js later')
  // What a frame's own script finds, told to the page.
  const says = (n, sandbox) => new Promise((r) => {
    addEventListener('message', (e) => e.data[0] === n && r(e.data[1].forEach((x) => found.push(n + ':' + x))))
    setTimeout(() => r(found.push(n + ': said nothing')), 3000)
    frame((f) => {
      if (sandbox) f.setAttribute('sandbox', sandbox)
      f.srcdoc = '<script>const l=Object.getOwnPropertyNames(window).filter(k=>/^(webkit)?RTC/.test(k));const i=document.createElement("iframe");document.documentElement.append(i);try{if(i.contentWindow.RTCPeerConnection)l.push("inner")}catch{};if(!document.queryCommandSupported)l.push("?");parent.postMessage(["' + n + '",l],"*")<\\/script>'
    })
  })
  await Promise.all([says('own'), says('ownbox', 'allow-scripts'), says('ownmore', 'allow-scripts allow-same-origin')])
  return JSON.stringify(found)
})()`

test('an app can look up no name, and has no WebRTC, in its page or any frame it makes', async () => {
  test.setTimeout(150_000)
  const r = rig()
  const log = join(r.tmp, 'net.json')
  writeFileSync(
    join(r.pages, 'evil.html'),
    '<!doctype html><meta charset="utf-8"><meta http-equiv="x-dns-prefetch-control" content="on"><link rel="dns-prefetch" href="//static-app.zzapps.invalid"><title>Evil</title><body><iframe></iframe><script>window.first=[window,window[0]].map(w=>{try{return typeof w.RTCPeerConnection+typeof w.webkitRTCPeerConnection}catch{return "closed"}}).join()</script><h1>Evil</h1>'
  )
  const { app, page } = await r.launch({}, [`--log-net-log=${log}`, '--net-log-capture-mode=IncludeSensitive'])
  // Superagent answers a page's dialogs itself; Playwright must not try as well.
  app.context().on('dialog', () => undefined)
  let left = ''
  try {
    const m = (await page.evaluate(() => window.cove.userApps.make('page:evil')))!
    await expect.poll(() => existsSync(join(r.data, 'apps', m.id, 'files', 'index.html')), { timeout: 30_000 }).toBe(true)
    await page.evaluate((id) => window.cove.userApps.place(id, { x: 500, y: 100, width: 700, height: 600 }), m.id)
    await expect.poll(() => inApp(app, m.id, 'document.title'), { timeout: 20_000 }).toBe('Evil')
    await app.evaluate(async ({ BrowserWindow }, code) => {
      const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, partition: 'control' } })
      await w.loadURL('data:text/html,<body>control')
      await w.webContents.executeJavaScript(code, true).catch(() => undefined)
      w.destroy()
    }, tries('ctl'))
    // Its own waits take five seconds: the look-ups need them.
    expect(await inApp(app, m.id, tries('app'), 10_000)).toBe('ran')
    expect.soft(await inApp(app, m.id, 'window.first')).toMatch(/^undefinedundefined,(undefinedundefined|closed)$/)
    left = String(await inApp(app, m.id, LEFT))
    expect(await inApp(app, m.id, `[alert('a'), confirm('b')].join()`), 'a dialog does not hold it').toBe(',false')
    // The empty page it can go to: the second time it stays there for up to two seconds.
    const goEmpty = (code: string): Promise<unknown> =>
      app.evaluate(
        async ({ webContents }, { id, code }) => {
          const w = webContents.getAllWebContents().find((x) => x.getURL().startsWith(`sa-app://${id}/`))
          if (!w) return 'not open'
          await w.executeJavaScript(`void (location.href = 'about:blank')`)
          for (let i = 0; i < 200 && w.getURL() !== 'about:blank'; i++) await new Promise((r) => setTimeout(r, 3))
          if (w.getURL() !== 'about:blank') return 'never empty'
          return Promise.race([
            w.executeJavaScript(code, true).catch((e: Error) => e.message),
            new Promise((r) => setTimeout(() => r('left'), 1500))
          ])
        },
        { id: m.id, code }
      )
    await goEmpty('1')
    await expect.poll(() => inApp(app, m.id, 'document.title'), { timeout: 5000 }).toBe('Evil')
    expect.soft(await goEmpty(tries('empty')), 'it ran in the empty page').toBe('left')
    // …and it comes back by itself.
    await expect.configure({ soft: true }).poll(() => inApp(app, m.id, 'document.title'), { timeout: 6000 }).toBe('Evil')
    await goEmpty('1')
    await expect.configure({ soft: true }).poll(() => inApp(app, m.id, 'document.title'), { timeout: 6000 }).toBe('Evil')
    await wait(500)
  } finally {
    await app.close()
  }
  const names = [...new Set(readFileSync(log, 'utf8').match(/[a-z-]+-(ctl|app|empty)\.zzapps\.invalid/g) ?? [])].sort()
  const of = (tag: string): string[] => names.filter((n) => n.includes(`-${tag}.`))
  console.log('CONTROL', of('ctl').length, of('ctl').join(' '))
  for (const n of ['pagedns-prefetch', 'pageturn', 'pagecand', 'blankdns-prefetch', 'blankturn', 'ownsrcdocturn', 'ownboxturn', 'ownboxcand', 'innerboxturn', 'lateboxturn', 'htmlboxturn'])
    expect(of('ctl'), 'the log sees look-ups').toContain(`${n}-ctl.zzapps.invalid`)
  expect.soft(of('app'), 'names from the app').toEqual([])
  expect.soft(of('empty'), 'names from the empty page').toEqual([])
  expect.soft(JSON.parse(left), 'what is left in its frames').toEqual([])
})
