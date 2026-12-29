// The landing hero's still pictures (no JavaScript): the live hero, photographed on the step where an agent asks its question.
// Run: node scripts/landing-hero-stills.mjs <out folder>; it writes PNGs, saved as docs/shots/hero-conductor-*.webp afterwards.
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const out = resolve(process.argv[2]), docs = resolve(import.meta.dirname, '../../docs')
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
try {
  await Promise.all(['light', 'dark'].flatMap((theme) => [['mac', 1600], ['phone', 390]].map(async ([part, width]) => {
    const page = await browser.newPage({ viewport: { width, height: 1700 }, deviceScaleFactor: 2, colorScheme: theme })
    await page.route(/^https?:/, (r) => r.abort())
    await page.goto(pathToFileURL(join(docs, 'index.html')).href)
    await page.addStyleTag({ content: `html, body, body * { background: transparent !important; } *::before, *::after, .mock-glow, .mock-toggle, .mac .hl-phone { display: none !important; }
      .mock { width: ${part === 'mac' ? '1200px' : '340px'} !important; } .hl-mac { box-shadow: none !important; } .hl-phone { filter: none !important; } ${part === 'mac' ? '.hl-phone { display: none !important; }' : ''}` })
    await page.waitForFunction(() => document.querySelector('.mock').dataset.step === 'asks', null, { timeout: 60_000 })
    await page.waitForTimeout(1500)
    await page.locator(part === 'mac' ? '.hl-mac' : '.hl-phone').screenshot({ path: join(out, `${part}-${theme}.png`), omitBackground: true })
  })))
} finally { await browser.close() }
