// The landing page's builder pictures: the real app (landing-hero-app.mjs) on a made-up project, light, 2x, without the sidebar.
// Run: node scripts/landing-builder-shots.mjs <out folder>; the PNGs are saved as docs/shots/build-*-2.webp afterwards.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openDemo } from './landing-hero-app.mjs'
const out = resolve(process.argv[2]), W = 1320
mkdirSync(out, { recursive: true })
const me = (id, text) => ({ kind: 'msg', msg: { id, role: 'user', text } }), main = (id, text) => ({ kind: 'msg', msg: { id, role: 'assistant', text } }), start = (i) => ({ start: i })
const steps = (done, words) => ({ pct: Math.round((done / words.length) * 100), source: 'tasks', done, total: words.length, items: words.map((text, i) => ({ text, status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending' })) })
const FIVE = ['Read', 'Build', 'Test', 'Screenshots', 'Pull request']
const projects = [
  { name: 'storefront', chats: ['Fix the failing checkout test', 'Dark mode for settings', 'Slow product search', 'Guest checkout'] },
  { name: 'mobile-app', chats: ['Offline orders', 'Push notifications'] }
]
const a = (i, icon, branch, o) => ({ i, icon, branch, messages: 6, ...o })
const test = a(0, 'bug', 'fix-checkout-test', { state: 'done', summary: '48 of 48 tests pass. Pull request #218 is ready.', files: ['a', 'b'], progress: steps(5, FIVE) })
const dark = (o) => a(1, 'design', 'settings-dark-mode', o), slow = (o) => a(2, 'performance', 'faster-search', o), guest = (o) => a(3, 'feature', 'guest-checkout', o)
const other = [a(0, 'feature', 'offline-orders', { state: 'working', latest: 'Saving orders locally.', progress: steps(2, FIVE) }), a(1, 'feature', 'push', { state: 'working', latest: 'Asking for permission.', progress: steps(1, FIVE) })]
const shots = [
  { id: 'parallel', h: 660, agents: [test, dark({ state: 'working', latest: 'Taking screenshots.', progress: steps(3, FIVE) }), slow({ state: 'working', latest: 'Writing the migration.', progress: steps(2, FIVE) }), guest({ state: 'working', latest: 'Building the form.', progress: steps(1, FIVE) })],
    talk: [me('1', 'Four things for 2.4: the failing checkout test, dark mode in settings, the slow search, and guest checkout.'), main('2', 'Four agents, each on its own branch. I’ll tell you when one is ready to merge.'), start(0), start(1), start(2), start(3),
      main('3', '**#101** is done: tax was rounded twice. 48 of 48 tests pass, and pull request **#218** is ready.')] },
  { id: 'test', h: 740, page: true, agents: [guest({ state: 'working', latest: 'Checking the phone size.', progress: steps(3, FIVE) }), test],
    talk: [me('1', 'Try guest checkout on a phone size, start to finish.'), main('2', 'I opened it at 390 × 844 and placed a test order.'), main('3', 'One thing broke: the Pay button sat below the edge of the screen. I fixed it and ran it again. The order goes through now.')] }
]
const PAGE = `<style>.p{position:absolute;inset:0;background:#fff;color:#1d1d1f;font:14px/1.4 -apple-system,system-ui,sans-serif;padding:22px 24px;display:flex;flex-direction:column}.p *{box-sizing:border-box}.p b.l{font-size:17px;letter-spacing:-.01em}.p h1{font-size:28px;letter-spacing:-.02em;margin:22px 0 4px}.p small{color:#86868b;font-size:13px}.p label{display:block;margin-top:14px;font-size:12px;color:#6e6e73}.p .f{margin-top:5px;height:42px;border:1px solid #d2d2d7;border-radius:10px;display:flex;align-items:center;padding:0 12px;font-size:14px}.p .r{display:flex;justify-content:space-between;padding:9px 0;border-top:1px solid #ececf0}.p .r:last-of-type{font-weight:650}.p .pay{margin-top:18px;height:48px;border-radius:12px;background:#1f5d45;color:#fff;font-weight:600;display:grid;place-items:center;font-size:15px}.p .ok{margin-top:16px;border-radius:12px;background:#eaf6ef;color:#1f5d45;padding:12px 14px;font-weight:600}</style>
<div class="p"><b class="l">Harbour Goods</b><h1>Checkout</h1><small>As a guest, no account needed</small><label>Email<div class="f">sam@example.com</div></label><label>Address<div class="f">22B Harbour Lane, Westbridge</div></label><label>Card<div class="f">Test card ending 4242</div></label><div style="margin-top:22px"><div class="r"><span>Enamel mug × 2</span><span>€28.00</span></div><div class="r"><span>Delivery</span><span>€4.50</span></div><div class="r"><span>Total</span><span>€32.50</span></div></div><div class="pay">Pay €32.50</div><div class="ok">Order placed. Thank you, Sam.</div></div>`
const d = await openDemo(projects), { page } = d
try {
  const cdp = await page.context().newCDPSession(page)
  for (const s of shots) {
    const H = s.h
    await page.setViewportSize({ width: W, height: H })
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false })
    await d.state([s.agents, other]); await d.show(0, { main: s.talk }, 'light', s.page ? 'checkout' : null)
    const at = await page.evaluate(({ PAGE, open }) => {
      document.activeElement?.blur()
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      while (w.nextNode()) { const t = w.currentNode; t.data = t.data.replace(/^\/(?:private\/)?var\/folders\S*\/home\/(\S+)$/, '~/$1').replace(/Today \d+:\d\d [AP]M/, 'Today 9:41 AM').replace(/^New tab$/, open ? 'Checkout' : 'New tab').replace(/^Type an address$/, '') }
      const c = [...document.querySelectorAll('.split-side.desk')].find((e) => e.getBoundingClientRect().width > 50)?.getBoundingClientRect()
      if (open && c) document.body.insertAdjacentHTML('beforeend', `<div style="position:fixed;z-index:99;left:${c.x}px;top:${c.y + 39}px;width:${c.width}px;height:${c.height - 39}px;overflow:hidden">${PAGE}</div>`)
      const r = (q) => { const e = [...document.querySelectorAll(q)].find((x) => x.getBoundingClientRect().width > 50)?.getBoundingClientRect(); return e && [e.x, e.y, e.width, e.height].map(Math.round) }
      return { left: document.body.innerText.match(/\/var\/folders\S*/)?.[0], chat: r('.easy-scroll'), agents: r('.cd') }
    }, { PAGE, open: !!s.page })
    console.log(s.id, JSON.stringify(at))
    await page.waitForTimeout(600) // the edits above start the app's short fade on the percent chips: let it end
    writeFileSync(join(out, `${s.id}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 250, y: 10, width: 1060, height: H - 20, scale: 1 } })).data, 'base64'))
  }
} finally { await d.close() }
