import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import { join } from 'path'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * "Delete all closed" and the one confirmation on a COPY of the user's real stores
 * (COVE_PERF_DATA = a folder with cove.db and transcripts.sqlite). Opt-in; BULK_SHOTS=<folder>
 * saves the pictures. The data is cloned (APFS `cp -c`) into a temp folder first, so the copy
 * itself stays as it was and every run starts from it; the app runs with COVE_USER_DATA, which turns
 * the cleanup's folder removal off entirely (a folder is never touched here).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.BULK_SHOTS
const PROJECT = process.env.BULK_PROJECT ?? 'superagent'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and BULK_SHOTS')

test('real data: delete all closed agents with one confirmation, undo, then delete', async () => {
  test.setTimeout(300_000)
  const work = mkdtempSync(join(tmpdir(), 'cove-bulk-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(work, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-bulk-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: work,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  const theme = (page: Page, dark: boolean): Promise<void> =>
    page.evaluate(
      (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
      dark
    )
  const both = async (page: Page, name: string): Promise<void> => {
    for (const dark of [false, true]) {
      await theme(page, dark)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
    }
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      for (const k of Object.keys(localStorage))
        if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1920, 1000))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1200)

    await panel.getByTestId('conductor-filter-closed').click()
    await page.waitForTimeout(400)
    const closedCards = panel.locator('[data-testid=conductor-session]')
    const before = await closedCards.count()
    console.log('CLOSED', before)
    expect(before).toBeGreaterThanOrEqual(30)
    await both(page, '1-closed-filter')

    // One confirmation, listing everything.
    await panel.getByTestId('delete-all-closed').click()
    const dlg = page.getByTestId('bulk-confirm')
    await expect(dlg).toBeVisible()
    await dlg.getByTestId('bulk-details-toggle').click() // the rows are behind Details now
    const outcomes = await dlg
      .getByTestId('bulk-row')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-outcome')))
    console.log(
      'OUTCOMES',
      JSON.stringify(
        outcomes.reduce(
          (m: Record<string, number>, o) => ((m[o ?? ''] = (m[o ?? ''] ?? 0) + 1), m),
          {}
        )
      )
    )
    expect(outcomes.length).toBe(before)
    await both(page, '2-confirmation')

    // The helper sorts the flagged agents out by itself (a test instance saves nothing and treats
    // every folder as not ours, so they all clear); there is no tick to press.
    await expect(page.getByTestId('bulk-headline')).toBeVisible({ timeout: 120_000 })
    expect(await dlg.locator('input[type=checkbox]').count()).toBe(0)
    const goCount = Number(
      /Delete (\d+) agents?/.exec(await page.getByTestId('bulk-delete').innerText())?.[1]
    )
    expect(goCount).toBeGreaterThan(0)

    // Delete: the rows go at once, with an Undo toast; Undo brings them all back.
    await page.getByTestId('bulk-delete').click()
    await expect(page.getByTestId('bulk-toast')).toContainText(`Deleting ${goCount}`)
    await expect(dlg).toHaveCount(0)
    await expect(closedCards).toHaveCount(before - goCount)
    await both(page, '4-undo-toast')
    await page.getByTestId('bulk-undo').click()
    await expect(page.getByTestId('bulk-toast')).toContainText('Nothing was deleted')
    await expect(closedCards).toHaveCount(before)

    // Again, and let the window run out: they are really gone.
    await panel.getByTestId('delete-all-closed').click()
    await expect(page.getByTestId('bulk-confirm')).toBeVisible()
    await page.getByTestId('bulk-delete').click()
    await expect(page.getByTestId('bulk-toast')).toContainText(/Deleted \d+ agents?/, {
      timeout: 60_000
    })
    await page.waitForTimeout(600)
    await expect(closedCards).toHaveCount(before - goCount)
    await both(page, '5-result')
    // The list in main agrees (not only the hidden rows): reload and look again.
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await panel.getByTestId('conductor-filter-closed').click()
    await page.waitForTimeout(800)
    await expect(closedCards).toHaveCount(before - goCount)
    console.log('LEFT', before - goCount)
    await both(page, '6-after-reload')
  } finally {
    await app.close()
  }
})
