import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, copyFileSync, rmSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * MOFF 2026-12-02 on a COPY of the real stores (COVE_PERF_DATA, cloned again with `cp -c`): the
 * Conductor worked round a held spawn with a twin, and Main's chat showed four receipts for one task
 * ("Started #166", "Started #167" with the stub "(Start the held brief for #166 now…)", "Sent to
 * #167: Ignore the previous line…", "Closed #166"). Now they read as one line with the real brief.
 * HELD_SHOTS=<folder> saves light and dark (HELD_TAG: before / after); HELD_BEFORE=1 only takes the
 * pictures (with COVE_APP_OUT=<an older build's out>, inside app/). Launched through quiet-launch.cjs.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.HELD_SHOTS
const TAG = process.env.HELD_TAG ?? 'after'
const BEFORE = process.env.HELD_BEFORE === '1'
const PROJECT = process.env.HELD_PROJECT ?? 'mff-landingpage'
const TASK = process.env.HELD_TASK ?? '2 Saturday tickets'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: one task, one receipt, no stub brief', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-held-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-held-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const launcher = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), launcher)
  const app = await electron.launch({
    args: [launcher],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    await page.waitForTimeout(2500)
    const scroller = page.locator('.easy-scroll:visible').first()
    const receipts = page
      .locator('.easy-receipts:visible [data-testid=receipt]')
      .filter({ hasText: TASK })
    // A person's scroll (wheel) unpins the chat from its newest message; a bare scrollTop does not.
    const box = (await scroller.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    let found = false
    for (let k = 0; k < 200 && !found; k++) {
      if (await receipts.count()) found = true
      else {
        await page.mouse.wheel(0, -500)
        await page.waitForTimeout(120)
      }
    }
    expect(found, `a receipt for "${TASK}" in ${PROJECT}'s Conductor`).toBe(true)
    // Bring the first receipt to the middle with the wheel too.
    for (let k = 0; k < 20; k++) {
      const r = (await receipts.first().boundingBox())!
      const off = r.y - (box.y + box.height / 2 - 120)
      if (Math.abs(off) < 60) break
      await page.mouse.wheel(0, off)
      await page.waitForTimeout(150)
    }
    await page.waitForTimeout(600)
    const lines = await receipts.evaluateAll((els) =>
      els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 160))
    )
    console.log(`HELD ${TAG} receipts (${lines.length}):\n  ${lines.join('\n  ')}`)
    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(400)
        await page.screenshot({
          path: join(OUT, `held-receipts-${TAG}-${dark ? 'dark' : 'light'}.png`)
        })
      }
    }
    if (!BEFORE) {
      expect(lines).toHaveLength(1)
      expect(lines[0]).toMatch(/^✦ Started/)
      expect(lines[0]).toContain('#167')
      expect(lines.join(' ')).not.toMatch(/Start the held brief|Ignore the previous line|Closed/)
    }
  } finally {
    await app.close()
    for (const d of [fake, data]) rmSync(d, { recursive: true, force: true })
  }
})
