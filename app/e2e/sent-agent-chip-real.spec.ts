import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * A dropped agent in the SENT message draws as a chip (EasyChat SentAgentChip), on a COPY of the
 * real stores. COVE_PERF_DATA = a data_copy folder, SENTCHIP_SHOTS = pictures, SENTCHIP_PROJECT.
 * Runs inside the app's own test window (quiet mode), never the person's screen.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SENTCHIP_SHOTS
const WANT = process.env.SENTCHIP_PROJECT
const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and SENTCHIP_SHOTS')

test('real data: a sent agent reference is a chip', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-sentchip-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-sentchip-data-'))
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
    const pick = await page.evaluate(async (want) => {
      const tree = await window.cove.storeTree()
      let best: { id: string; name: string; open: number } | null = null
      for (const w of tree.flatMap((g) => g.workspaces)) {
        const st = await window.cove.conductorGet(w.id)
        if (!st) continue
        const open = st.sessions.filter((s) => s.status !== 'closed').length
        if (want ? w.name === want : !best || open > best.open)
          best = { id: w.id, name: w.name, open }
      }
      return best
    }, WANT)
    expect(pick).toBeTruthy()
    const main = page.locator('[data-conductor-main]:visible').first()
    const box = main.locator('textarea.easy-input')
    await expect(box).toBeEnabled({ timeout: 30_000 })
    await page.mouse.move(5, 5)
    await page.waitForTimeout(3000)
    const card = page
      .locator('[data-testid=conductor-panel]:visible [data-testid=conductor-session] .cr-open')
      .first()
    const tb = (await main.locator('.easy-scroll').first().boundingBox())!
    const fb = (await card.boundingBox())!
    await page.mouse.move(fb.x + 60, fb.y + 12)
    await page.mouse.down()
    await page.mouse.move(fb.x + 50, fb.y + 16, { steps: 4 })
    await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 12 })
    await page.waitForTimeout(250)
    await page.mouse.up()
    await expect(main.getByTestId('agent-attachment')).toHaveCount(1)
    await page.keyboard.type('what is this one doing?')
    await page.keyboard.press('Enter')
    await expect(main.getByTestId('agent-attachment')).toHaveCount(0)
    // Attached agents ride above the words in the bubble, as a row of chips.
    const row = main.getByTestId('sent-agents').last()
    await expect(row).toBeVisible({ timeout: 15_000 })
    const sent = row.getByTestId('sent-agent-chip').first()
    await expect(sent).toBeVisible()
    const bubble = row.locator('xpath=..')
    await expect(bubble).toContainText('what is this one doing?')
    const rb = (await row.boundingBox())!
    const words = (await bubble.boundingBox())!
    expect(rb.y - words.y).toBeLessThan(20) // the chips lead the bubble
    console.log('CHIP', JSON.stringify(await sent.textContent()), await sent.getAttribute('data-chat'))
    await page.mouse.move(5, 5)
    for (const dark of [false, true]) {
      await theme(page, dark)
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(OUT!, `sent-chip-${dark ? 'dark' : 'light'}.png`) })
    }
    await theme(page, false)
    if (await sent.getAttribute('data-chat')) {
      await sent.click()
      await expect(page.getByTestId('agent-docked-chat').first()).toBeVisible({ timeout: 15_000 })
    }
  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
  }
})
