import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * The delete card on a COPY of the person's real stores (2026-12-01: 9 closed agents of the
 * superagent project read "unsaved changes"). Opt-in:
 *   COVE_PERF_DATA=<copy> BULKDIRT_SHOTS=<folder> [BULKDIRT_LABEL=before|after]
 *   [BULKDIRT_PROJECT=superagent] [COVE_APP_OUT=out-before] [BULKDIRT_EXPECT_GO=8]
 * The data is cloned (cp -c) first. COVE_E2E_BULK_READ lets the plan READ the agents' real folders
 * and the project's checkout (git without optional locks: nothing is written); the run never presses
 * Delete, and a test instance refuses to remove any folder anyway. Launched through quiet-launch.cjs
 * so no native dialog can reach the screen.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.BULKDIRT_SHOTS
const LABEL = process.env.BULKDIRT_LABEL ?? 'after'
const PROJECT = process.env.BULKDIRT_PROJECT ?? 'superagent'
const APP_OUT = join(__dirname, '..', process.env.COVE_APP_OUT ?? 'out')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and BULKDIRT_SHOTS')

function quietEntry(out: string): string {
  const to = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

test(`real data: the delete card for closed agents (${LABEL})`, async () => {
  test.setTimeout(300_000)
  const work = mkdtempSync(join(tmpdir(), 'cove-bulkdirt-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(work, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-bulkdirt-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [quietEntry(APP_OUT)],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_E2E_BULK_READ: '1',
      COVE_USER_DATA: work,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  const both = async (page: Page, name: string): Promise<void> => {
    for (const dark of [false, true]) {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT!, `${LABEL}-${name}-${dark ? 'dark' : 'light'}.png`) })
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
    const closed = await panel.locator('[data-testid=conductor-session]').count()
    console.log('CLOSED', closed)

    await panel.getByTestId('delete-all-closed').click()
    const dlg = page.getByTestId('bulk-confirm')
    await expect(dlg).toBeVisible({ timeout: 60_000 })
    await dlg.getByTestId('bulk-details-toggle').click() // the rows are behind Details now
    const rowsOf = await dlg.getByTestId('bulk-row').evaluateAll((els) =>
      els.map((e) => ({
        outcome: e.getAttribute('data-outcome'),
        text: (e.textContent ?? '').replace(/\s+/g, ' ').trim()
      }))
    )
    console.log('ROWS', JSON.stringify(rowsOf, null, 1))
    expect(rowsOf.length).toBe(closed)
    await both(page, '1-card')

    const note = dlg.getByTestId('bulk-project-edits')
    if (await note.count()) {
      console.log('NOTE', await note.textContent())
      await dlg.getByTestId('bulk-project-edits-view').click()
      await page.waitForTimeout(300)
      await both(page, '2-card-view')
    }
    if (process.env.BULKDIRT_EXPECT_GO)
      expect(rowsOf.filter((r) => r.outcome === 'go').length).toBe(
        Number(process.env.BULKDIRT_EXPECT_GO)
      )
    // Never delete here: Cancel.
    await page.getByTestId('bulk-cancel').click()
    await expect(dlg).toHaveCount(0)
  } finally {
    await app.close()
  }
})
