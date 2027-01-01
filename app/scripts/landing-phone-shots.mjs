/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JS */
// The landing page's pictures for a phone (docs/shots/*-phone-light-*.webp): the same jobs as the wide pictures, in the real app
// (landing-hero-app.mjs) in a small window.
// Only the part the text beside each one talks about is kept (`clip`, in the window's px). Made-up data only.
// Run: node scripts/landing-phone-shots.mjs <out folder> [id …]; landing-phone-save.py turns the PNGs into docs/shots.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openDemo } from './landing-hero-app.mjs'
const [, , to, ...only] = process.argv, out = resolve(to), SIDE = 440
mkdirSync(out, { recursive: true })
// Slide 1 as it is in the wide picture: the agent sends it in its answer.
const slide = join(out, 'slide.png')
execFileSync('python3', ['-c', 'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("RGB").crop((391, 179, 1141, 600)).save(sys.argv[2])', resolve(import.meta.dirname, '../../docs/shots/deck-light-1800.webp'), slide])
const field = (l, v) => `<label>${l}<div class="f">${v}</div></label>`
const STYLE = '<style>.p{position:absolute;inset:0;overflow:hidden;background:#fff;color:#1d1d1f;font:14px/1.4 -apple-system,system-ui,sans-serif}.p *{box-sizing:border-box}'
const FORM = () => `${STYLE}.p{background:#f3f5f9}.p header{display:flex;align-items:center;height:50px;padding:0 20px;background:#1d3d6b;color:#fff;font-weight:700;font-size:16px}.p h1{font-size:21px;letter-spacing:-.02em;margin:14px 20px 10px}.p .s{display:flex;gap:5px;margin:0 20px 14px}.p .s i{flex:1;height:4px;background:#3f8a56}.p .s i:last-child{background:#2557a7}.p section{margin:0 20px;padding:12px 16px 16px;border:1px solid #dfe3ea;border-radius:10px;background:#fff}.p h2{font-size:15px;margin:0}.p .g{display:grid;grid-template-columns:minmax(0,6fr) minmax(0,7fr);gap:0 12px}.p label{display:block;margin-top:9px;font-size:12px;font-weight:600;color:#55595f}.p .f{margin-top:3px;height:33px;padding:0 9px;white-space:nowrap;display:flex;align-items:center;border:1px solid #8cc79c;border-radius:7px;background:#f4faf5;color:#1d1d1f;font-weight:400;font-size:13px;letter-spacing:-.01em}</style>
<div class="p"><header>Westbridge Council</header><h1>Renew your resident parking permit</h1><div class="s"><i></i><i></i><i></i><i></i><i></i></div><section><h2>Your details</h2><div class="g">${field('Title', 'Mx')}${field('First name', 'Sam')}${field('Last name', 'Rivera')}${field('Date of birth', '14 / 06 / 1989')}${field('Phone', '07700 900 418')}${field('Email', 'sam.rivera@mail.example')}</div></section></div>`
const SHOP = () => `${STYLE}.p{padding:16px 24px}.p h1{font-size:24px;letter-spacing:-.02em;margin:0 0 8px}.p .r{display:flex;justify-content:space-between;padding:8px 0;border-top:1px solid #ececf0}.p .r.t{font-weight:650}.p .pay{margin-top:10px;height:44px;border-radius:12px;background:#1f5d45;color:#fff;font-weight:600;display:grid;place-items:center;font-size:15px}.p .ok{margin-top:12px;border-radius:12px;background:#eaf6ef;color:#1f5d45;padding:11px 14px;font-weight:600}</style>
<div class="p"><h1>Checkout</h1><div class="r"><span>Enamel mug × 2</span><span>€28.00</span></div><div class="r"><span>Delivery</span><span>€4.50</span></div><div class="r t"><span>Total</span><span>€32.50</span></div><div class="pay">Pay €32.50</div><div class="ok">Order placed. Thank you, Sam.</div></div>`
const shots = [
  { id: 'deck', w: 860, h: 600, clip: [443, 8, 409, 584], p: { space: 'Work', project: 'Northwind', title: 'Board slides for Thursday', others: [] },
    talk: ['Make six slides for Thursday’s board meeting from the Q4 numbers in the sales sheet. Our colours, not too much text.', `Your deck is ready: **Q4 board update**, six slides.\n\n![Q4 board update](${slide})\n\nThe numbers come straight from the sheet; revenue is **€2.41M, +24%** on Q3.`] },
  { id: 'form', w: 1330, h: 480, clip: [443, 8, 437, 464], page: FORM, tab: 'Westbridge Council', p: { space: 'Personal', project: 'Home', title: 'Renew the parking permit', others: [] },
    talk: ['My parking permit runs out at the end of the month. Renew it on the council site, same car.', 'All five steps are filled in and checked. It’s **€36.00 for 12 months**, from 1 January.\n\nThe payment is yours: press **Pay €36.00** when you’re happy.'] },
  { id: 'test', w: 890, h: 516, clip: [443, 8, 439, 500], page: SHOP, tab: 'Checkout', p: { space: 'Studio', project: 'storefront', title: 'Guest checkout', others: [] },
    talk: ['Try guest checkout on a phone size, start to finish.', 'I opened it at 390 × 844 and placed a test order.\n\nOne thing broke: the Pay button sat below the edge of the screen. I fixed it and ran it again. The order goes through now.'] }
].filter((s) => !only.length || only.includes(s.id))
const d = await openDemo([{ name: 'demo', chats: ['One'] }]), { page } = d
try {
  const cdp = await page.context().newCDPSession(page)
  for (const s of shots) {
    await page.evaluate((w) => localStorage.setItem('cove.sidebarWidth', String(w)), SIDE)
    await d.plainChats({ ...s.p, chats: [s.p.title], before: [s.talk] })
    await page.setViewportSize({ width: s.w, height: s.h })
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: s.w, height: s.h, deviceScaleFactor: 2, mobile: false })
    if (s.page) { await page.locator('.tile-browser-btn:visible').first().click(); await page.waitForTimeout(1500) }
    const at = await page.evaluate((tab) => {
      document.activeElement?.blur()
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      while (w.nextNode()) { const t = w.currentNode; t.data = t.data.replace(/^\/(?:private\/)?var\/folders\S*\/home\/(\w+)\S*$/, '~/$1').replace(/Today \d+:\d\d [AP]M/, 'Today 9:41 AM').replace(/^New tab$/, tab || 'New tab').replace(/^Type an address$/, '') }
      const c = [...document.querySelectorAll('.split-side.desk')].find((e) => e.getBoundingClientRect().width > 50)?.getBoundingClientRect()
      return c && { x: c.x, y: c.y, w: c.width, h: c.height, left: document.body.innerText.match(/\/var\/folders\S*/)?.[0] }
    }, s.tab)
    console.log(s.id, JSON.stringify(at))
    if (s.page) await page.evaluate(({ at, html }) => document.body.insertAdjacentHTML('beforeend', `<div id="lp-page" style="position:fixed;z-index:99;left:${at.x}px;top:${at.y + 39}px;width:${at.w}px;height:${at.h - 39}px;overflow:hidden">${html}</div>`), { at, html: s.page() })
    await page.waitForTimeout(600)
    writeFileSync(join(out, `${s.id}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: s.clip[0], y: s.clip[1], width: s.clip[2], height: s.clip[3], scale: 1 } })).data, 'base64'))
  }
} finally { await d.close() }
