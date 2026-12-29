// The picture people see when superagent.computer is shared (og:image): the landing page's logo, headline and hero
// screen on one 1200x630 card. Run it again when the landing hero changes: `node scripts/link-preview.mjs`.
// Apps cache a preview by its address, so a new picture needs a NEW file name here and in the og:/twitter: tags of
// docs/index.html, docs/docs/index.html, docs/privacy.html and docs/support.html.
// Everything that matters stays in the middle: some apps crop the card to a square.
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const docs = resolve(dirname(fileURLToPath(import.meta.url)), '../../docs')
const out = resolve(process.argv[2] || join(docs, 'link-preview-2026-12.png'))
const data = (file, type) => `data:image/${type};base64,${readFileSync(join(docs, file)).toString('base64')}`

const html = `<!doctype html><meta charset="utf-8"><style>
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
</style>
<div class="brand"><img src="${data('logo.png', 'png')}">Superagent</div>
<h1>A new way to<br>use your computer.</h1>
<img class="win" src="${data('shots/hero-light-2400.webp', 'webp')}">`

const browser = await chromium.launch({ args: ['--use-mock-keychain', '--password-store=basic'] })
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 })
  await page.setContent(html)
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())))
  await page.screenshot({ path: out })
} finally {
  await browser.close()
}
console.log(out)
