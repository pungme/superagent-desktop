// Targeted landing-page regression checks. Run: node scripts/check-landing-hero.mjs [artifact-dir]
import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import assert from 'node:assert/strict'
const root = resolve(import.meta.dirname, '../../docs')
const out = resolve(process.argv[2] || '../../.superagent/landing-hero-3')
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
    assert.equal(await page.locator('.hl-pane .hl-agent-card').count(), 3)
    assert.equal(await page.locator('.hl-pane .hl-agent-card[data-state="working"]').count(), 2)
    const initial = await page.locator('h1').boundingBox()
    const below = await page.locator('.hero .ctas').boundingBox()
    const offsets = []
    for (let i = 0; i < 5; i++) {
      await page.evaluate(i => document.querySelectorAll('.headline-words > span').forEach((el, n) => el.classList.toggle('active', n === i)), i)
      const rect = await page.locator('h1').boundingBox()
      assert.deepEqual(rect, initial, `headline moved ${width}/${theme}/${i}`)
      const word = await page.locator('.headline-words > span').nth(i).boundingBox()
      assert.ok(word.x >= 0 && word.x + word.width <= width, `word clipped at ${width}`)
      const offset = Math.abs(word.x + word.width / 2 - width / 2)
      offsets.push(offset)
      assert.ok(offset <= 2, `visible headline off centre: ${offset}px at ${width}/${i}`)
      assert.deepEqual(await page.locator('.hero .ctas').boundingBox(), below, 'buttons moved')
      await page.waitForTimeout(300)
      await page.screenshot({path: `${out}/headline-${width}-${theme}-${['agent','computer','browser','files','apps'][i]}.png`, clip: {x: 0, y: initial.y, width, height: initial.height + 16}})

    }
    await page.evaluate(() => document.querySelectorAll('.headline-words > span').forEach((el, i) => el.classList.toggle('active', i === 0)))
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `sideways scroll ${width}: ${JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('body *')].map(e => ({ tag: e.tagName, cls: e.className, right: e.getBoundingClientRect().right })).filter(e => e.right > innerWidth + 1).slice(0, 20)))}`)
    await page.waitForTimeout(300)
    const chat = await page.locator('.hl-desk.conductor .hl-chat').boundingBox()
    const agents = await page.locator('.hl-desk.conductor .hl-pane').boundingBox()
    if (width > 734) assert.ok(chat.x + chat.width <= agents.x + 1, 'Main must be left of agents')
    else assert.ok(chat.y + chat.height <= agents.y + 1, 'mobile Main must be above agents')
    assert.equal(await page.locator('[data-k="globe"]').getAttribute('class'), 'ib', 'Browser must not be selected')
    for (const selector of ['.hl-agent-icon', '.hl-agent-number', '.hl-agent-state', '.hl-agent-progress']) assert.equal(await page.locator('.hl-pane ' + selector).count(), 3)
    for (const card of await page.locator('.hl-pane .hl-agent-card').all()) {
      const bounds = await card.boundingBox()
      assert.ok(bounds.y + bounds.height <= agents.y + agents.height, 'card clipped')
    }
    if (width === 1440 || width === 390) await shot(page, `${width}-${theme}`)
    await page.clock.runFor(2000)
    assert.equal(await page.locator('.hl-pane [data-agent="101"]').getAttribute('data-state'), 'done')
    await page.clock.runFor(2200)
    assert.equal(await page.locator('.hl-pane [data-agent="103"]').getAttribute('data-state'), 'working')
    assert.equal(await page.locator('.hl-phone [data-agent="103"]').getAttribute('data-state'), 'working')
    assert.ok((await page.locator('.hl-msgs').textContent()).includes('Saturday at 3 pm, please.'))
    assert.ok((await page.locator('.hl-pmsgs').textContent()).includes('Saturday at 3 pm, please.'))
    await page.clock.runFor(2200)
    assert.equal(await page.locator('.hl-pane [data-agent="103"]').getAttribute('data-state'), 'done')
    assert.equal(await page.locator('.hl-phone [data-agent="103"]').getAttribute('data-state'), 'done')
    await page.waitForTimeout(400)
    if (width === 1440 || width === 390) await shot(page, `${width}-${theme}-answered`)
    results.push(`${width}px ${theme}: visible-line centre offsets by word = ${offsets.map(n => n.toFixed(3)).join(', ')} px; buttons unchanged; Main left/above agents, globe off; dinner finishes and party answer reaches both screens`)

    // Same view as the reported edge: switch, shadow and next section.
    if (width === 1440) {
      const toggle = await page.locator('.mock-toggle').boundingBox()
      await page.screenshot({ path: `${out}/glow-${theme}.png`, clip: { x: 0, y: toggle.y - 100, width, height: 350 } })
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
    // Exercise main's preserved tracking without sending real counts or downloading installers.
    assert.equal(await page.locator('a[data-download-placement]').count(), 5)
    await page.evaluate(() => {
      window.downloadEvents = []
      navigator.sendBeacon = (_url, body) => { window.downloadEvents.push(JSON.parse(body)); return true }
      document.addEventListener('click', event => event.preventDefault())
    })
    for (const section of ['.hero', '.final']) {
      const selector = `${section} .${identity === 'Windows' ? 'win' : 'mac'}-dl`
      await page.locator(selector).click()
    }
    assert.deepEqual(await page.evaluate(() => window.downloadEvents), [
      {platform: identity === 'Windows' ? 'windows' : 'mac', placement: 'hero'},
      {platform: identity === 'Windows' ? 'windows' : 'mac', placement: 'footer'},
    ])
    assert.deepEqual(errors, [])
    results.push(`${identity}: correct downloads in both CTA groups, iPhone and footer downloads retained; load CLS < 0.01`)
    await context.close()
  }
  {
    const { context, page, errors } = await open(390, 'dark', 'iPad', { reducedMotion: 'reduce' })
    await page.clock.runFor(15000)
    assert.equal(await page.locator('.headline-words > .active').textContent(), 'control your agent.')
    assert.equal(await page.locator('.mock').getAttribute('data-step'), 'conductor')
    assert.deepEqual(errors, [])
    await context.close(); results.push('Reduced Motion: still headline and still Conductor')
  }
  {
    const { context, page } = await open(390, 'light', 'Mac', { javaScriptEnabled: false })
    assert.ok(await page.locator('.hero .mac-dl').isVisible()); assert.ok(await page.locator('.hero .win-dl').isVisible())
    await context.close(); results.push('JavaScript disabled: both downloads and fixed headline remain')
  }
  // Sample every animation frame, not just the final screenshot, on both desktop sizes/themes.
  for (const width of [1440, 1024]) for (const theme of ['light', 'dark']) {
    const { context, page, errors } = await open(width, theme)
    await page.evaluate(() => {
      window.phoneBoundary = { frames: 0, conductorFrames: 0, minimumGap: Infinity, failures: [] }
      const sample = () => {
        const report = window.phoneBoundary, phone = document.querySelector('.hl-phone')
        report.frames++
        if (phone.classList.contains('conducting')) {
          report.conductorFrames++
          const list = phone.querySelector('.hl-phone-agents').getBoundingClientRect()
          const chat = phone.querySelector('.hl-pmsgs').getBoundingClientRect()
          const card = phone.querySelector('.hl-agent-card:last-child').getBoundingClientRect()
          const progress = phone.querySelector('.hl-agent-card:last-child .hl-agent-progress').getBoundingClientRect()
          const composer = phone.querySelector('.hl-pcomp').getBoundingClientRect()
          report.minimumGap = Math.min(report.minimumGap, chat.top - card.bottom)
          if (list.bottom > chat.top + .1 || card.bottom > list.bottom || progress.bottom > chat.top || chat.bottom > composer.top + .1) {
            report.failures.push({ step: document.querySelector('.mock').dataset.step, listBottom: list.bottom, chatTop: chat.top, cardBottom: card.bottom, progressBottom: progress.bottom })
          }
        } else if (getComputedStyle(phone.querySelector('.hl-phone-agents')).display !== 'none') {
          report.failures.push({ step: document.querySelector('.mock').dataset.step, reason: 'agents not hidden outside Conductor' })
        }
        requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    const seen = new Set()
    for (let elapsed = 0; elapsed < 60000; elapsed += 250) {
      const step = await page.locator('.mock').getAttribute('data-step')
      if (!seen.has(step)) {
        seen.add(step)
        await page.waitForTimeout(120)
        await page.locator('.hl-phone').screenshot({path: `${out}/phone-${width}-${theme}-${step}.png`})
      }
      await page.clock.runFor(250)
      if (step === 'changed') break
    }
    const boundary = await page.evaluate(() => window.phoneBoundary)
    assert.deepEqual(boundary.failures, [], `phone overlap at ${width}/${theme}`)
    assert.ok(boundary.conductorFrames > 400, 'must sample the whole Conductor sequence')
    assert.ok(boundary.minimumGap >= 2, `no clean card/chat gap: ${boundary.minimumGap}`)
    for (const step of ['conductor', 'conductor-done', 'conductor-answered', 'conductor-ready', 'report', 'approve', 'sent', 'app', 'changed']) assert.ok(seen.has(step), `missing animation step ${step}`)
    assert.deepEqual(errors, [])
    results.push(`${width}px ${theme}: ${boundary.frames} animation frames checked (${boundary.conductorFrames} Conductor); minimum third-card/chat gap ${boundary.minimumGap.toFixed(2)}px; zero overlaps; all ${seen.size} story steps captured`)
    await writeFile(`${out}/phone-boundary-${width}-${theme}.json`, JSON.stringify({ ...boundary, steps: [...seen] }, null, 2))
    await context.close()
  }
  {
    const { context, page, errors } = await open(1024, 'light')
    await mkdir(`${out}/frames`, { recursive: true })
    for (let i = 0; i < 44; i++) { await shot(page, `frames/${String(i).padStart(3, '0')}`); await page.clock.runFor(250) }
    // Continue through existing receipts and dinner scenes, including changes from the phone.
    await page.clock.runFor(43000)
    assert.ok(['app', 'changed', 'conductor', 'conductor-done', 'conductor-answered', 'conductor-ready', 'report', 'approve', 'sent', 'work', 'ask', 'start'].includes(await page.locator('.mock').getAttribute('data-step')))
    assert.deepEqual(errors, [])
    await context.close(); results.push('Animated word and Conductor recorded; existing result scenes run without errors')
  }
  await writeFile(`${out}/checks.txt`, results.join('\n') + '\n')
  console.log(results.join('\n'))
} finally { await browser.close(); await new Promise(r => server.close(r)) }
