// Pictures of our pages on their own: node e2e/_shot-pages.cjs <out> [app,app]. Made-up entries, plain headless browser.
// CATALOG=1: only the two pictures the Apps page shows, <app>-<theme>.jpg (assets/app-pictures).
const { chromium } = require('@playwright/test'), { readFileSync, mkdirSync } = require('node:fs'), { join } = require('node:path')
const DATA = require('./_catalog-data.cjs'), DIR = process.env.PAGES || join(__dirname, '..', 'src', 'main', 'catalog')
// SHIP=<entries.json of e2e/ship-check.spec.ts>: a finished check, with the problem that shows most first.
if (process.env.SHIP) {
  const d = Object.fromEntries(Object.entries(JSON.parse(readFileSync(process.env.SHIP, 'utf8'))).filter(([k]) => k.startsWith('d:')).map(([k, v]) => [k.slice(2), JSON.parse(v)]))
  d.problems.sort((a, b) => (b.id === 'p-total') - (a.id === 'p-total'))
  DATA['ship-check'] = d
}
const [out, only] = process.argv.slice(2), file = (n) => readFileSync(join(DIR, n), 'utf8')
;(async () => {
  mkdirSync(out, { recursive: true })
  const b = await chromium.launch({ args: ['--use-mock-keychain', '--password-store=basic'] })
  const pics = !!process.env.CATALOG, apps = only ? only.split(',') : Object.keys(DATA), bad = []
  await Promise.all(apps.map(async (app) => {
    const html = file(app + '.html').replace('/* shared.css */', () => file('shared.css')).replace('/* shared.js */', () => file('shared.js'))
    for (const full of pics ? [true] : [false, true]) for (const theme of ['light', 'dark']) for (const width of pics ? [1200] : [380, 1100]) {
      const p = await b.newPage({ viewport: { width, height: width === 380 ? 780 : 800 }, colorScheme: theme, locale: 'en-US', deviceScaleFactor: 1.5 })
      p.on('pageerror', (e) => bad.push(`${app}: ${e.message}`))
      await p.route('http://app/**', (r) => r.request().url().endsWith('.json') ? r.fulfill({ contentType: 'application/json', body: '[]' }) : r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }))
      await p.addInitScript((d) => { const s = { ...d }; window.superagent = { data: { get: (k, f) => (k in s ? structuredClone(s[k]) : f), set: (k, v) => (s[k] = structuredClone(v)), remove: (k) => delete s[k], keys: () => Object.keys(s) } } }, full ? DATA[app] : {})
      await p.goto('http://app/index.html'); await p.waitForTimeout(700)
      const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      if (over > 0) bad.push(`${app} ${width} ${full ? 'filled' : 'empty'}: ${over}px too wide`)
      if (pics) { await p.screenshot({ path: join(out, `${app}-${theme}.jpg`), type: 'jpeg', quality: 84 }); await p.close(); continue }
      await p.screenshot({ path: join(out, `${app}-${full ? 'filled' : 'empty'}-${width === 380 ? 'narrow' : 'wide'}-${theme}.png`), fullPage: full && width === 380 })
      await p.close()
    }
  }))
  await b.close(); console.log(bad.length ? bad.join('\n') : 'no errors, nothing too wide')
})()
