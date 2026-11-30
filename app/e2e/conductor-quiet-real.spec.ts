import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Superagent's notices in Main's chat on a COPY of the user's real stores (COVE_PERF_DATA = a
 * folder holding copies of cove.db and transcripts.sqlite; cloned again with `cp -c`, so the copy
 * itself is never written). 2026-12-01: the WePush Conductor showed a whole heartbeat prompt and
 * Main's "Nothing new for you…" bubble. Now each notice is one quiet line in the Conductor's
 * voice and a quiet check folds into "Checked on the agents at …, nothing new".
 * QUIET_SHOTS=<folder> saves light and dark (QUIET_TAG names them: before / after);
 * QUIET_BEFORE=1 only takes the pictures (with COVE_APP_OUT=<an older build's out>).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.QUIET_SHOTS
const TAG = process.env.QUIET_TAG ?? 'after'
const BEFORE = process.env.QUIET_BEFORE === '1'
const PROJECT = process.env.QUIET_PROJECT ?? 'wepush'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: no heartbeat prompt or "nothing new" bubble in the Conductor', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-quiet-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-quiet-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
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
    // What the chat draws at the bottom, then going up until a check-in line is on screen.
    const visibleText = (): Promise<string> =>
      scroller.evaluate((el) => (el as HTMLElement).innerText)
    // The bottom first: the view of the 2026-12-01 screenshot (heartbeat at 23:46, reply at 23:56).
    for (let k = 0; k < 8; k++) {
      await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight))
      await page.waitForTimeout(250)
    }
    const bottom = await visibleText()
    console.log(`QUIET ${TAG} bottom:\n${bottom.slice(-700)}`)
    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(400)
        await page.screenshot({
          path: join(OUT, `conductor-quiet-${TAG}-bottom-${dark ? 'dark' : 'light'}.png`)
        })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    if (!BEFORE) {
      expect(bottom).toMatch(/Checked on the agents at \d/)
      expect(bottom).not.toMatch(/Nothing new for you|heartbeat: nothing happened|Say nothing/)
    }
    const seen: string[] = [bottom]
    let found = false
    for (let k = 0; k < 120 && !found; k++) {
      const n = await page
        .locator('[data-testid=system-notice]:visible')
        .filter({ hasText: /heartbeat|check on the agents|Checked on the agents/i })
        .count()
      if (n) {
        found = true
        break
      }
      await scroller.evaluate((el) => (el.scrollTop = Math.max(0, el.scrollTop - 600)))
      await page.waitForTimeout(120)
      seen.push(await visibleText())
    }
    const note = page
      .locator('[data-testid=system-notice]:visible')
      .filter({ hasText: /heartbeat|check on the agents|Checked on the agents/i })
      .last()
    if (found) await note.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(500)
    seen.push(await visibleText())
    const all = seen.join('\n')
    console.log(`QUIET ${TAG} found=${found}`)
    const lines = await page
      .locator('[data-testid=system-notice]:visible')
      .evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ')))
    console.log(`QUIET ${TAG} lines on screen:\n  ${lines.join('\n  ')}`)

    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(400)
        await page.screenshot({
          path: join(OUT, `conductor-quiet-${TAG}-${dark ? 'dark' : 'light'}.png`)
        })
      }
    }
    if (!BEFORE) {
      expect(found, 'a check-in line in the WePush Conductor').toBe(true)
      expect(all).not.toMatch(
        /Say nothing to the person|heartbeat: nothing happened|The load is \d|\[Superagent\]|\[quiet\]/
      )
      expect(all).not.toMatch(/^Nothing new for you/m)
    }
  } finally {
    await app.close()
    for (const d of [fake, data]) rmSync(d, { recursive: true, force: true })
  }
})
