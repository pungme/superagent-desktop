// The picture people see when superagent.computer is shared (og:image): the landing page's logo, headline and live hero
// (the Conductor with its three developer jobs, its neighbours in the carousel looking in from the sides; photographed from
// docs/index.html) on one 1200x630 card. Run it again when the landing hero changes: `node scripts/link-preview.mjs`.
// Apps cache a preview by its address, so a new picture needs a NEW file name here and in the og:/twitter: tags of
// docs/index.html, docs/docs/index.html, docs/privacy.html and docs/support.html.
// Everything that matters stays in the middle: some apps crop the card to a square.
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const docs = resolve(dirname(fileURLToPath(import.meta.url)), '../../docs')
const out = resolve(process.argv[2] || join(docs, 'link-preview-2026-12-31.png'))
const data = (file, type) => `data:image/${type};base64,${readFileSync(join(docs, file)).toString('base64')}`

const card = (hero) => `<!doctype html><meta charset="utf-8"><style>
  * { margin: 0; box-sizing: border-box; }
  body { position: relative; width: 1200px; height: 630px; overflow: hidden; background: #fff; color: #1d1d1f; text-align: center;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif; -webkit-font-smoothing: antialiased; }
  body::before { content: ""; position: absolute; inset: 0; background:
    radial-gradient(60% 70% at 12% 78%, rgba(120, 140, 255, .34), transparent 70%),
    radial-gradient(50% 65% at 90% 66%, rgba(255, 150, 190, .34), transparent 70%),
    radial-gradient(45% 50% at 55% 100%, rgba(90, 210, 220, .30), transparent 70%); }
  .brand { position: relative; display: flex; align-items: center; justify-content: center; gap: 12px; padding-top: 34px; font-size: 32px; line-height: 44px; font-weight: 600; }
  .brand img { width: 44px; height: 44px; }
  h1 { position: relative; margin-top: 14px; font-size: 70px; line-height: 74px; font-weight: 700; letter-spacing: -.022em; }
  .win { position: absolute; left: 70px; top: 284px; width: 1060px; border-radius: 13px;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, .08), 0 24px 70px -12px rgba(30, 30, 60, .42); }
  .win.side { opacity: .62; } .win.a { transform: translateX(calc(-93% - 22px)) scale(.86); } .win.b { transform: translateX(calc(93% + 22px)) scale(.86); }
</style>
<div class="brand"><img src="${data('logo.png', 'png')}">Superagent</div>
<h1>A simpler way to<br>control your agent.</h1>
<img class="win side a" src="${data('shots/hero-card-launch-light-1200.webp', 'webp')}"><img class="win side b" src="${data('shots/hero-card-expenses-light-1200.webp', 'webp')}"><img class="win" src="${hero}">`

const browser = await chromium.launch({ args: ['--use-mock-keychain', '--password-store=basic'] })
try {
  // The hero as the page draws it, without the iPhone in front; nothing outside docs/ is loaded.
  const site = await browser.newPage({ viewport: { width: 1440, height: 1600 }, deviceScaleFactor: 2, colorScheme: 'light' })
  await site.route(/^https?:/, (r) => r.abort())
  await site.goto(pathToFileURL(join(docs, 'index.html')).href, { waitUntil: 'domcontentloaded' })
  await site.addStyleTag({ content: '.hl-phone { visibility: hidden !important; } .mock-glow, .hl-card { display: none !important; } .hl-mac { box-shadow: none !important; } body, main, section { background: transparent !important; }' })
  await site.waitForFunction(() => document.querySelector('.mock')?.dataset.step === 'asks', null, { timeout: 60_000 })
  await site.waitForTimeout(900)
  const hero = (await site.locator('.hl-mac').screenshot({ omitBackground: true })).toString('base64')
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 })
  await page.setContent(card(`data:image/png;base64,${hero}`))
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())))
  await page.screenshot({ path: out })
} finally {
  await browser.close()
}
console.log(out)
