// Targeted landing-page regression checks. Run: node scripts/check-landing-hero.mjs [artifact-dir] [docs-dir]
import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import assert from 'node:assert/strict'
const root = resolve(process.argv[3] || resolve(import.meta.dirname, '../../docs'))
const out = resolve(process.argv[2] || '../../.superagent/landing-hero-4/checks')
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
const results = [], names5 = [0, 1, 2, 3, 4]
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
  // Parts that don't touch each other run side by side, in three rounds.
  await Promise.all([1440, 1024, 768, 390].flatMap(width => ['light', 'dark'].map(async theme => {
    const { context, page, errors } = await open(width, theme, width === 390 ? 'iPhone' : width === 768 ? 'iPad' : 'Mac')
    assert.equal(await page.locator('.mock').getAttribute('data-theme'), theme)
    assert.equal(await page.locator('.hl-body .cr[data-chat]').count(), 3)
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
    results.push(`${width}px ${theme}: visible-line centre offsets by word = ${offsets.map(n => n.toFixed(3)).join(', ')} px; buttons unchanged`)
    assert.deepEqual(errors, [], `console ${width}/${theme}`)
    results.push(`${width}px ${theme}: words fit, fixed heading bounds, no horizontal overflow or console errors`)
    await context.close()
  })))
  await Promise.all([...Object.keys(identities).map(async identity => {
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
  }), (async () => {
    const { context, page, errors } = await open(390, 'dark', 'iPad', { reducedMotion: 'reduce' })
    await page.clock.runFor(15000)
    assert.equal(await page.locator('.headline-words > .active').textContent(), 'control your agent.')
    assert.equal(await page.locator('.mock').getAttribute('data-step'), 'asks')
    const names = page.locator('.mock-ex button'), marked = () => names.evaluateAll(bs => bs.map(b => b.getAttribute('aria-pressed')))
    assert.deepEqual(await marked(), ['true', 'false', 'false', 'false', 'false'])
    for (const [k, still] of ['send-ask', 'build-asks', 'trip-asks', 'launch-asks'].entries()) {
      await names.nth(k + 1).click(); await page.waitForTimeout(500); await page.clock.runFor(15000)
      assert.equal(await page.locator('.mock').getAttribute('data-step'), still); assert.deepEqual(await marked(), names5.map((_, n) => String(n === k + 1)))
    }
    assert.equal(await page.evaluate(() => document.querySelector('.mock').getAnimations({ subtree: true }).length), 0, 'something moves in reduced motion')
    assert.deepEqual(errors, [])
    await context.close(); results.push('Reduced Motion: still headline, one still per example, only the current name marked')
  })(), (async () => {
    const { context, page } = await open(390, 'light', 'Mac', { javaScriptEnabled: false })
    assert.ok(await page.locator('.hero .mac-dl').isVisible()); assert.ok(await page.locator('.hero .win-dl').isVisible())
    for (const [w, seen] of [[390, '.mock-phone'], [1440, '.mock-mac img']]) {
      await page.setViewportSize({ width: w, height: 1700 }); await page.locator(seen).scrollIntoViewIfNeeded(); await page.waitForTimeout(600)
      const src = await page.locator(seen).getAttribute('src'); assert.ok(src.startsWith('shots/hero-conductor-') && await page.locator(seen).isVisible(), `still at ${w}`)
      await page.screenshot({ path: `${out}/no-js-${w}.png` })
    }
    await context.close(); results.push('JavaScript disabled: the still pictures show the Conductor; both downloads and fixed headline remain')
  })()])
  await Promise.all([(async () => {
    // The example names: a click goes there, and all of it waits while out of sight.
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } }), page = await context.newPage()
    await page.goto(url); await page.waitForFunction(() => document.querySelector('.mock.live'))
    const step = () => page.locator('.mock').getAttribute('data-step'), names = page.locator('.mock-ex button')
    const filled = k => names.nth(k).locator('i').evaluate(e => new DOMMatrix(getComputedStyle(e).transform).a)
    await names.nth(1).click(); await page.waitForFunction(() => document.querySelector('.mock').dataset.step === 'receipts')
    const label = await page.locator('.hl-mac').getAttribute('aria-label'); assert.match(label, /one chat/); assert.doesNotMatch(label, /Conductor/)
    const a = await filled(1); await page.waitForTimeout(1000); const b = await filled(1); assert.ok(b > a && b < 1, `bar ${a} ${b}`)
    await page.evaluate(() => scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })); await page.waitForTimeout(500)
    const c = await filled(1), at = await step(); await page.waitForTimeout(5000); assert.equal(await filled(1), c, 'the bar runs out of sight'); assert.equal(await step(), at)
    await names.nth(0).click(); await page.waitForFunction(() => document.querySelector('.mock').dataset.step === 'jobs'); assert.equal(await names.nth(0).getAttribute('aria-pressed'), 'true')
    await context.close(); results.push('Example names: a click switches, the bar fills, all of it waits out of sight')
  })(),
  (async () => {
    // The carousel: arrows go round both ways, a neighbour's window can be clicked, and under the pointer it stays on its slide.
    const context = await browser.newContext({ viewport: { width: 1440, height: 1700 } }), page = await context.newPage(), asked = []
    page.on('request', r => asked.push(r.url().split('/').pop()))
    await page.goto(url); await page.waitForFunction(() => document.querySelector('.mock.live'))
    assert.ok(!asked.some(u => /hero-more|hero-card/.test(u)), 'later slides are fetched before the first one plays')
    const slide = s => page.waitForFunction(s => document.querySelector('.mock').dataset.slide === s && !document.querySelector('.hl-mac.leave'), s, { timeout: 8000 })
    const [back, on] = [page.locator('.mock-go').nth(0), page.locator('.mock-go').nth(1)]
    await back.click(); await slide('launch'); await back.click(); await slide('trip'); await on.click(); await slide('launch'); await on.click(); await slide('software')
    await page.locator('.hl-card.side').evaluateAll(cs => cs.find(c => c.getBoundingClientRect().left > 700).click()); await slide('expenses')
    // Clicked twice in a hurry: the last one counts, and the window ends in the middle.
    await page.evaluate(() => { const b = document.querySelectorAll('.mock-ex button'); b[2].click(); setTimeout(() => b[4].click(), 200); setTimeout(() => b[3].click(), 450) }); await slide('trip'); await page.waitForTimeout(900)
    assert.equal(await page.evaluate(() => { const a = document.querySelector('.hl-mac').getBoundingClientRect(), b = document.querySelector('.mock-win').getBoundingClientRect(); return Math.abs(a.left - b.left) + Math.abs(a.width - b.width) < 1 }), true, 'the window is not in the middle')
    await on.click(); await slide('launch'); await page.waitForFunction(() => document.querySelector('.mock').dataset.step === 'launch-done', null, { timeout: 20000 })
    await page.waitForFunction(() => document.querySelector('.mock').dataset.step !== 'launch-done', null, { timeout: 20000 })
    assert.equal(await page.locator('.mock').getAttribute('data-step'), 'launch-start', 'it moved on under the pointer')
    await context.close(); results.push('Carousel: arrows both ways, a click on a neighbour, three clicks in a hurry, stays under the pointer; later slides are fetched after the first plays')
  })(),
  ...[390, 320].map(async width => {
    // Further down: no whole Mac window on a phone. Each picture has its own small one, and the drawings show a part at a time.
    const context = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2 }), page = await context.newPage(), errors = []
    page.on('pageerror', e => errors.push(e.message)); await page.goto(url)
    for (const img of await page.locator('.why-grid picture img, .shot-frame img').all()) {
      await img.evaluate(e => { e.loading = 'eager'; return e.decode() })
      const [src, w] = await img.evaluate(e => [e.currentSrc, e.getBoundingClientRect().width])
      assert.match(src, /-phone-light-/); assert.ok(w >= width * .93, `${src} is ${w}px wide at ${width}`)
    }
    for (const name of ['conductor', 'worktrees', 'simulator', 'agents']) {
      const scales = await page.evaluate(name => { const g = window.__gfx[name], s = document.querySelector(`[data-g="${name}"] .gfx-stage`), all = []
        for (let t = 0; t <= g.end; t += 100) { g.seek(t); all.push(new DOMMatrix(getComputedStyle(s).transform).a) } return all }, name)
      assert.ok(Math.min(...scales) >= (width / 390) * .8, `${name} too small to read at ${width}: ${Math.min(...scales)}`)
    }
    // Turned on its side and back: the whole window, then a part again.
    const scale = () => page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector('[data-g="conductor"] .gfx-stage')).transform))
    await page.setViewportSize({ width: 844, height: 390 }); await page.waitForTimeout(300); assert.equal((await scale()).e, 0)
    await page.setViewportSize({ width, height: 844 }); await page.waitForTimeout(300); assert.ok((await scale()).e < 0)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); assert.deepEqual(errors, [])
    await context.close(); results.push(`${width}px: every picture further down is its phone one, the drawings can be read, turning the phone works`)
  }),
  // One whole loop in real time, every frame, all sizes and themes side by side.
  ...[1440, 1024, 390, 360].flatMap(width => ['light', 'dark'].map(async theme => {
    const context = await browser.newContext({ viewport: { width, height: 1700 }, colorScheme: theme }), page = await context.newPage(), errors = []
    page.on('pageerror', e => errors.push(e.message)); page.on('console', e => { if (e.type() === 'error') errors.push(e.text()) })
    await page.goto(url)
    const r = await page.evaluate(() => new Promise(done => {
      const mock = document.querySelector('.mock'), phone = document.querySelector('.hl-phone'), root = document.querySelector('.hl-mac').shadowRoot
      const place = JSON.stringify(phone.getBoundingClientRect()), tall = document.documentElement.scrollHeight
      const out = { frames: 0, steps: [], failures: [], gap: Infinity, hidden: 0 }, box = e => e.getBoundingClientRect()
      const fail = why => { const f = `${mock.dataset.step}: ${why}`; if (!out.failures.includes(f)) out.failures.push(f) }
      const sample = () => {
        const step = mock.dataset.step, everyday = ['receipts', 'send-ask', 'sent'].includes(step)
        if (out.steps.at(-1) !== step) { if (step === 'jobs' && out.steps.length > 1) return done(out); out.steps.push(step) }
        out.frames++
        if (document.documentElement.scrollWidth > innerWidth) fail('sideways scroll')
        if (JSON.stringify(box(phone)) !== place) fail('the iPhone moved')
        if (document.documentElement.scrollHeight !== tall) fail('the page changed its height')
        const own = { bui: 'courier-app', tri: 'Vienna', lau: 'tideline' }[step.slice(0, 3)]
        if (innerWidth > 734) {
          const win = box(document.querySelector('.hl-mac')), cards = [...root.querySelectorAll('.cr[data-chat]')], rows = [...root.querySelectorAll('.sidebar-conductor-mark')].map(e => e.closest('.sidebar-conductor') || e.parentElement)
          if (everyday) {
            const text = root.querySelector('.hl-body').innerText.replace(/^Agents$/m, ''), home = [...root.querySelectorAll('.hl-body *')].find(e => !e.childElementCount && e.textContent.trim() === 'Home' && box(e).left - win.left < 200)
            if (/conductor|\bagents\b/i.test(text) || cards.length || root.querySelector('.sidebar-conductor-top, .sidebar-conductor-name')) fail('the everyday example shows the Conductor')
            if (/mobile-app|storefront/i.test(text)) fail('the other example shows through')
            if (root.querySelectorAll('.easy-guard').length !== (step === 'send-ask' ? 1 : 0)) fail('not one question in one place')
            if (home && box(phone).top < box(home).bottom) fail('the iPhone covers the project')
          } else if (own) {
            const text = root.querySelector('.hl-body').innerText, side = root.querySelector('.hl-side-page')
            if (!text.includes(own) || /conductor|storefront|receipts/i.test(text)) fail('not its own project on screen')
            if (own !== 'tideline' && !side) fail('nothing beside the chat')
          } else if (cards.length < 2 || rows.length !== 2) fail(`the Conductor is not visible: ${cards.length} agents, ${rows.length} projects`)
          for (const c of cards) { const b = box(c); if (b.right > win.right || b.bottom > win.bottom) fail('agent card outside the window') }
          for (const c of rows) { const gap = box(phone).top - box(c).bottom; out.gap = Math.min(out.gap, gap); if (gap < 0) fail('the iPhone covers a Conductor row') }
          const page = root.querySelector('.hl-side-page'), chat = root.querySelector('.easy-scroll')
          if (page && chat && box(page).right > box(chat).left + 1) fail('the page covers the chat')
          if (['answered', 'all-done'].includes(step) && root.querySelector('.easy-choices button:not([disabled])')) fail('answer buttons stay')
        } else {
          if (!box(phone).width || box(phone).left < 0 || box(phone).right > innerWidth) fail('iPhone outside the page')
          if (box(document.querySelector('.mock-bar')).right > innerWidth || [...document.querySelectorAll('.mock-nav, .mock-toggle')].some(e => box(e).left < 0 || box(e).right > innerWidth)) fail('the switch is cut')
          const bar = box(document.querySelector('.mock-bar'))
          if (box(phone).bottom > bar.top && bar.bottom > box(phone).top && box(phone).left < bar.right) fail('iPhone over the switch')
          // The Mac window is the main thing, at a size that can be read; the iPhone stands small at its corner.
          const win = box(document.querySelector('.hl-mac')), body = root.querySelector('.hl-root:not(.hl-old *)'), scale = box(body).width / 1200
          if (win.width < innerWidth * .9 || win.height < win.width * 1.15 || box(phone).width > win.width / 3) fail('the Mac window is not the main thing')
          if (scale < .68) fail(`too small to read: ${scale.toFixed(2)}`)
          if (box(body).left > win.left + 1 || box(body).right < win.right - 1 || box(body).top > win.top + 1 || box(body).bottom < win.bottom - 1) { if (!root.querySelector('.hl-old')) fail('the view leaves the window') }
          if (performance.getEntriesByType('resource').some(e => /hero-card/.test(e.name))) fail('pictures of windows nobody sees are fetched')
        }
        requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }))
    assert.deepEqual(r.failures, [], `${width}/${theme}`); assert.equal(r.steps.length, 17, r.steps.join()); assert.deepEqual(errors, [])
    results.push(`${width}px ${theme}: whole loop, ${r.frames} frames, ${r.steps.length} steps; no overlap${width > 734 ? `, Conductor and agents in every software frame and in no everyday one, iPhone ${r.gap.toFixed(1)}px below the Conductor rows` : ''}, no sideways scroll, no console errors`)
    await context.close()
  }))])
  await writeFile(`${out}/checks.txt`, results.join('\n') + '\n')
  console.log(results.join('\n'))
} finally { await browser.close(); await new Promise(r => server.close(r)) }
