// The landing hero's pictures, photographed from the live hero: the first slide while an agent asks (no JavaScript;
// docs/shots/hero-conductor-*), and every slide's first step (its window at the sides of the carousel; docs/shots/hero-card-*).
// Run: node scripts/landing-hero-stills.mjs <out folder>; it writes PNGs, then the .webp pictures in docs/shots (Pillow in /usr/bin/python3).
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const out = resolve(process.argv[2]), docs = resolve(import.meta.dirname, '../../docs')
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
const first = { software: 'jobs', expenses: 'receipts', building: 'build-work', trip: 'trip-look', launch: 'launch-start' }, keys = Object.keys(first)
const jobs = ['light', 'dark'].flatMap((theme) => [['mac', 1600], ['phone', 390], ...keys.map((k) => [k, 1600])].map((x) => [theme, ...x]))
const shoot = async ([theme, part, width]) => {
  const page = await browser.newPage({ viewport: { width, height: 1700 }, deviceScaleFactor: 2, colorScheme: theme }), window = part !== 'phone', k = keys.indexOf(part)
  await page.route(/^https?:/, (r) => r.abort())
  await page.goto(pathToFileURL(join(docs, 'index.html')).href)
  await page.addStyleTag({ content: `html, body, body * { background: transparent !important; } *::before, *::after, .mock-glow, .mock-bar, .hl-card { display: none !important; }
    .mock { width: ${window ? '1200px' : '340px'} !important; } .hl-mac { box-shadow: none !important; } .hl-phone { filter: none !important; ${window ? 'display: none !important;' : 'width: 340px !important; margin: 0 !important;'} } ${window ? '' : '.mock-win { visibility: hidden; }'}` })
  await page.waitForFunction(() => document.querySelector('.mock.live'))
  if (k > 0) await page.evaluate((k) => document.querySelectorAll('.mock-ex button')[k].click(), k)
  await page.waitForFunction((s) => document.querySelector('.mock').dataset.step === s, k < 0 ? 'asks' : first[part], { timeout: 60_000 })
  await page.waitForTimeout(1300)
  await page.locator(window ? '.hl-mac' : '.hl-phone').screenshot({ path: join(out, `${part}-${theme}.png`), omitBackground: true })
  await page.close()
}
try { for (let i = 0; i < jobs.length; i += 5) await Promise.all(jobs.slice(i, i + 5).map(shoot)) } finally { await browser.close() }
execFileSync('/usr/bin/python3', ['-c', `
import sys
from PIL import Image
out, to = sys.argv[1:3]
for part in ['mac', 'phone'] + sys.argv[3].split(','):
    for t in ('light', 'dark'):
        im = Image.open(f'{out}/{part}-{t}.png')
        name = {'mac': 'hero-conductor', 'phone': 'hero-conductor-phone'}.get(part, 'hero-card-' + part)
        for w in ((340, 680) if part == 'phone' else (1200, 2400)):
            im.resize((w, round(im.height * w / im.width)), Image.LANCZOS).save(f'{to}/{name}-{t}-{w}.webp', quality=82, method=6)
`, out, join(docs, 'shots'), keys.join(',')], { stdio: 'inherit' })
