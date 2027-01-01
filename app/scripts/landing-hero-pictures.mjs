// Draws the pictures agents put in their replies in the landing hero (landing-hero-pages.mjs) into docs/shots/hero-pic-*.webp,
// and as PNGs for the test copies of the Mac and iPhone apps. Run: node scripts/landing-hero-pictures.mjs <folder for the PNGs>
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pictures, pictureCss, css } from './landing-hero-pages.mjs'
const out = resolve(process.argv[2]), docs = resolve(import.meta.dirname, '../../docs'), at = join(docs, '_pic.html')
mkdirSync(out, { recursive: true })
// The finished report is drawn by the page itself (hero-live.js), so its picture is taken from there.
const live = readFileSync(join(docs, 'hero-live.js'), 'utf8'), pdf = live.slice(live.indexOf('  const ROWS ='), live.indexOf('  /* ---------- the iPhone')), pdfCss = live.slice(live.indexOf('/* the PDF */'), live.indexOf('`\n\n  const h ='))
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 600 }, deviceScaleFactor: 1 })
  const shoot = async (name, html) => { writeFileSync(at, html); await page.goto(pathToFileURL(at).href); await page.waitForTimeout(150); await page.screenshot({ path: join(out, `${name}.png`) }) }
  for (const [name, html] of Object.entries(pictures)) await shoot(name, `<!doctype html><meta charset="utf-8"><style>${pictureCss}${css}</style>${html}`)
  await shoot('report', `<!doctype html><meta charset="utf-8"><style>${pictureCss} body { --fit: 1.09; } ${pdfCss} .hl-pdfbar { display: none !important; } .hl-pdf { top: 0 !important; background: #fff !important; } .hl-page { top: -14px !important; box-shadow: none !important; }</style><body></body><script>const svg = () => '';${pdf};document.body.innerHTML = PDF</script>`)
} finally { await browser.close(); rmSync(at, { force: true }) }
execFileSync('/usr/bin/python3', ['-c', `
import sys, glob, os
from PIL import Image
for f in glob.glob(sys.argv[1] + '/*.png'): Image.open(f).convert('RGB').save(f'{sys.argv[2]}/hero-pic-{os.path.basename(f)[:-4]}.webp', quality=80, method=6)
`, out, join(docs, 'shots')])
