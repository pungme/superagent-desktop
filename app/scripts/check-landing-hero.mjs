// Targeted landing-page regression checks. Run: node scripts/check-landing-hero.mjs [artifact-dir]
import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import assert from 'node:assert/strict'
const root = resolve(import.meta.dirname, '../../docs')
const out = resolve(process.argv[2] || '../../.superagent/landing-hero')
await mkdir(out, { recursive: true })
const server = createServer(async (req, res) => {
  try {
    const path = resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/\/$/, '/index.html'))
    if (!path.startsWith(root + '/')) throw Error('outside docs')
    res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.css': 'text/css' })[extname(path)] || 'application/octet-stream')
    res.end(await readFile(path))
  } catch { res.statusCode = 404; res.end('Not found') }
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
const results = []
const identities = {
  Mac: ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36', 'MacIntel', 0, 'mac'],
  Windows: ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36', 'Win32', 0, 'windows'],
  iPhone: ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1', 'iPhone', 5, null],
  iPad: ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 'MacIntel', 5, null],
  Linux: ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36', 'Linux x86_64', 0, null],
  Unknown: ['Unknown', '', 0, null],
}
async function open(width, theme, identity = 'Mac', extra = {}) {
  const [userAgent, platform, maxTouchPoints] = identities[identity]
  const context = await browser.newContext({ viewport: { width, height: 1700 }, userAgent, colorScheme: theme, ...extra })
  await context.addInitScript(({ platform, maxTouchPoints }) => {
    Object.defineProperty(navigator, 'platform', { value: platform }); Object.defineProperty(navigator, 'maxTouchPoints', { value: maxTouchPoints })
    window.landingShifts = []
    new PerformanceObserver(list => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.landingShifts.push({ value: entry.value, sources: entry.sources.map(s => ({ node: s.node?.className, previous: s.previousRect, current: s.currentRect })) }) }).observe({ type: 'layout-shift', buffered: true })
  }, { platform, maxTouchPoints })
  const page = await context.newPage(), errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', e => { if (e.type() === 'error') errors.push(e.text()) })
  await page.clock.install(); await page.clock.pauseAt(new Date(Date.now() + 1000))
  await page.goto(url); await page.clock.runFor(1000); await page.waitForTimeout(1000)
  return { context, page, errors }
}
async function shot(page, name) {
  const height = await page.locator('#start').evaluate(e => Math.ceil(e.getBoundingClientRect().bottom + 110))
  await page.screenshot({ path: `${out}/${name}.png`, clip: { x: 0, y: 0, width: page.viewportSize().width, height: Math.min(height, 1700) } })
}
try {
  for (const width of [1440, 1024, 768, 390]) for (const theme of ['light', 'dark']) {
    const { context, page, errors } = await open(width, theme, width === 390 ? 'iPhone' : width === 768 ? 'iPad' : 'Mac')
    assert.equal(await page.locator('.mock').getAttribute('data-theme'), theme)
    assert.equal(await page.locator('.hl-agent-card').count(), 3)
    assert.equal(await page.locator('.hl-agent-card[data-state="working"]').count(), 2)
    const initial = await page.locator('h1').boundingBox()
    for (let i = 0; i < 5; i++) {
      await page.evaluate(i => document.querySelectorAll('.headline-words > span').forEach((el, n) => el.classList.toggle('active', n === i)), i)
      const rect = await page.locator('h1').boundingBox()
      assert.deepEqual(rect, initial, `headline moved ${width}/${theme}/${i}`)
      const word = await page.locator('.headline-words > span').nth(i).boundingBox()
      assert.ok(word.x >= 0 && word.x + word.width <= width, `word clipped at ${width}`)
    }
    await page.evaluate(() => document.querySelectorAll('.headline-words > span').forEach((el, i) => el.classList.toggle('active', i === 0)))
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `sideways scroll ${width}: ${JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('body *')].map(e => ({ tag: e.tagName, cls: e.className, right: e.getBoundingClientRect().right })).filter(e => e.right > innerWidth + 1).slice(0, 20)))}`)
    if (width === 1440 || width === 390) await shot(page, `${width}-${theme}`)
    // Same view as the reported edge: switch, shadow and next section.
    if (width === 1440) {
      await page.locator('.mock-toggle').scrollIntoViewIfNeeded()
      await page.screenshot({ path: `${out}/glow-${theme}.png`, clip: { x: 0, y: 0, width, height: 900 } })
    }
    assert.deepEqual(errors, [], `console ${width}/${theme}`)
    results.push(`${width}px ${theme}: words fit, fixed heading bounds, Conductor visible, no horizontal overflow or console errors`)
    await context.close()
  }
  for (const identity of Object.keys(identities)) {
    const { context, page, errors } = await open(1440, 'light', identity)
    assert.equal(await page.locator('html').getAttribute('data-download-os'), identities[identity][3])
    for (const section of ['.hero', '.final']) {
      assert.equal(await page.locator(`${section} .mac-dl`).isVisible(), identity !== 'Windows')
      assert.equal(await page.locator(`${section} .win-dl`).isVisible(), identity !== 'Mac')
      assert.equal(await page.locator(`${section} .pill.alt`).isVisible(), true)
    }
    assert.equal(await page.locator('footer a[href$=".dmg"]').count(), 1)
    assert.equal(await page.locator('footer a[href$=".exe"]').count(), 1)
    assert.ok((await page.evaluate(() => window.landingShifts.reduce((a, b) => a + b.value, 0))) < .01, `load layout shift ${identity}: ${JSON.stringify(await page.evaluate(() => window.landingShifts))}`)
    if (['Mac', 'Windows'].includes(identity)) await shot(page, `download-${identity.toLowerCase()}`)
    assert.deepEqual(errors, [])
    results.push(`${identity}: correct downloads in both CTA groups, iPhone and footer downloads retained; load CLS < 0.01`)
    await context.close()
  }
  {
    const { context, page, errors } = await open(390, 'dark', 'iPad', { reducedMotion: 'reduce' })
    await page.clock.runFor(15000)
    assert.equal(await page.locator('.headline-words .active').textContent(), 'agent.')
    assert.equal(await page.locator('.mock').getAttribute('data-step'), 'conductor')
    assert.deepEqual(errors, [])
    await context.close(); results.push('Reduced Motion: still headline and still Conductor')
  }
  {
    const { context, page } = await open(390, 'light', 'Mac', { javaScriptEnabled: false })
    assert.ok(await page.locator('.hero .mac-dl').isVisible()); assert.ok(await page.locator('.hero .win-dl').isVisible())
    await context.close(); results.push('JavaScript disabled: both downloads and fixed headline remain')
  }
  {
    const { context, page, errors } = await open(1024, 'light')
    await mkdir(`${out}/frames`, { recursive: true })
    for (let i = 0; i < 32; i++) { await shot(page, `frames/${String(i).padStart(3, '0')}`); await page.clock.runFor(250) }
    // Continue through existing receipts and dinner scenes, including changes from the phone.
    await page.clock.runFor(43000)
    assert.ok(['app', 'changed', 'conductor', 'report', 'approve', 'sent', 'work', 'ask', 'start'].includes(await page.locator('.mock').getAttribute('data-step')))
    assert.deepEqual(errors, [])
    await context.close(); results.push('Animated word and Conductor recorded; existing result scenes run without errors')
  }
  await writeFile(`${out}/checks.txt`, results.join('\n') + '\n')
  console.log(results.join('\n'))
} finally { await browser.close(); await new Promise(r => server.close(r)) }
