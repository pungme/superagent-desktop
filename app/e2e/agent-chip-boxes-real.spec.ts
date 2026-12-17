import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * A dropped agent chip in Main's box and in an opened agent's box, on a COPY of the real stores
 * (COVE_PERF_DATA = a data_copy folder, CHIPBOX_SHOTS = pictures). Quiet mode: the app's own test
 * window, never the person's screen.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CHIPBOX_SHOTS
const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and CHIPBOX_SHOTS')

test('real data: agent chips in Main and in an opened agent', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-chipbox-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-chipbox-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  mkdirSync(OUT!, { recursive: true })
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  const app = await electron.launch({
    args: [to],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const theme = (page: Page, dark: boolean): Promise<void> =>
    page.evaluate(
      (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
      dark
    )
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('[data-conductor-main]', { timeout: 60_000 })
    const main = page.locator('[data-conductor-main]:visible').first()
    await expect(main.locator('textarea.easy-input')).toBeEnabled({ timeout: 30_000 })
    await page.mouse.move(5, 5)
    await page.waitForTimeout(3000)
    const cards = page.locator(
      '[data-testid=conductor-panel]:visible [data-testid=conductor-session] .cr-open'
    )
    const dragTo = async (idx: number, area: ReturnType<Page['locator']>): Promise<void> => {
      const c = cards.nth(idx)
      await c.scrollIntoViewIfNeeded()
      await page.mouse.move(5, 5)
      await page.waitForTimeout(500)
      const fb = (await c.boundingBox())!
      const tb = (await area.boundingBox())!
      await page.mouse.move(fb.x + 60, fb.y + 12)
      await page.mouse.down()
      await page.mouse.move(fb.x + 50, fb.y + 16, { steps: 4 })
      await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 12 })
      await page.waitForTimeout(250)
      await page.mouse.up()
      await page.waitForTimeout(300)
    }
    const shoot = async (name: string, el: ReturnType<Page['locator']>): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(page, dark)
        await page.waitForTimeout(300)
        await el.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(page, false)
    }
    // Main's box.
    await dragTo(0, main.locator('.easy-scroll').first())
    await expect(main.getByTestId('agent-chip')).toHaveCount(1)
    await page.keyboard.type('and more')
    await page.mouse.move(5, 5)
    await shoot('main-box', main.locator('.easy-input-box').first())
  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
  }
})
