import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Card toolbar (icons + words) on a COPY of the user's real stores (COVE_PERF_DATA = a folder with copies
 * of cove.db and transcripts.sqlite; the app runs on the copy and spawns nothing real). Opt-in.
 * TB_SHOTS=<folder> saves the pictures. TB_BEFORE=1 + COVE_APP_OUT=<an old build's out/> takes
 * the same crops of a build without the feature (no checks). TB_PROJECT picks the project.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.TB_SHOTS
const BEFORE = !!process.env.TB_BEFORE
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.TB_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
setTimeout(() => process.exit(0), 90_000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and TB_SHOTS')

/* eslint-disable @typescript-eslint/no-explicit-any */
test('real data: the card toolbar corner, light and dark', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-tb-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: DATA!, COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(Number(process.env.TB_W ?? 1440), 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel.locator('[data-testid=conductor-session]').first()).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(2000)
    const n = await panel.locator('[data-testid=conductor-session]').count()
    console.log('CARDS', n)
    const tag = process.env.TB_TAG ?? 'after'
    const pick = process.env.TB_TICKET
    let card = panel.locator('[data-testid=conductor-session]').first()
    if (pick) card = panel.locator('[data-testid=conductor-session]', { hasText: '#' + pick }).first()
    for (const dark of [false, true]) {
      await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
      await page.waitForTimeout(300)
      const t = dark ? 'dark' : 'light'
      await card.scrollIntoViewIfNeeded()
      await card.hover()
      await page.waitForTimeout(900)
      const b = (await card.boundingBox())!
      const clip = { x: b.x + b.width - 296, y: b.y - 4, width: 300, height: Math.min(b.height + 8, 70) }
      await page.screenshot({ path: join(OUT!, `corner${process.env.TB_W ? '-w' + process.env.TB_W : ''}-${tag}-${t}.png`), clip })
      await page.screenshot({ path: join(OUT!, `card-${tag}-${t}.png`), clip: { x: b.x - 4, y: b.y - 4, width: b.width + 8, height: b.height + 8 } })
      if (!BEFORE) {
        for (const name of ['Keep going', 'Peek', 'Delete', 'Set state']) {
          const btn = card.locator(`.cr-act[data-tip^="${name}"]`).first()
          if (await btn.count()) {
            await btn.hover()
            await page.waitForTimeout(400)
            await page.screenshot({ path: join(OUT!, `corner${process.env.TB_W ? '-w' + process.env.TB_W : ''}-${tag}-${t}-${name.replace(' ', '')}.png`), clip })
          }
        }
        // overlap check: no two toolbar buttons share pixels
        const boxes = await card.locator('.cr-actions > *').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right, e.getAttribute('aria-label') ?? e.textContent] }))
        await card.hover(); await page.waitForTimeout(300)
        const bx = await card.locator('.cr-actions > *').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right] }))
        for (let i = 1; i < bx.length; i++) expect(bx[i][0]).toBeGreaterThanOrEqual(bx[i - 1][1] - 0.5)
        console.log('BUTTONS', JSON.stringify(boxes))
      }
    }
  } finally {
    await app.close()
  }
})
