import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import { join } from 'path'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * "Delete all closed" with the helper that sorts the flagged agents out (the person: "this is so
 * annoying", "i would not know what to do"), on a COPY of the real stores (COVE_PERF_DATA) with the
 * real agent folders READ (COVE_E2E_BULK_READ: git only reads, nothing is saved or removed; the
 * helper's `write` is off in a test instance). Opt-in; CLEAR_SHOTS=<folder> saves the pictures,
 * CLEAR_PROJECT picks the project (default mff-landingpage, the screenshot's).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CLEAR_SHOTS
const PROJECT = process.env.CLEAR_PROJECT ?? 'mff-landingpage'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and CLEAR_SHOTS')

test('real data: the delete dialog sorts the agents out and asks plain questions', async () => {
  test.setTimeout(300_000)
  const work = mkdtempSync(join(tmpdir(), 'cove-clear-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(work, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-clear-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: work,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_BULK_READ: '1',
      COVE_E2E_TRIAGE_MS: process.env.CLEAR_PAUSE ?? '120',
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
      await page.waitForTimeout(350)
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
    const seg = panel.getByTestId('conductor-filter-closed')
    if (await seg.count()) await seg.click()
    else await panel.getByTestId('conductor-filter-menu').selectOption('closed')
    await page.waitForTimeout(400)

    await panel.getByTestId('delete-all-closed').click()
    const dlg = page.getByTestId('bulk-confirm')
    await expect(dlg).toBeVisible({ timeout: 90_000 })
    // 1. It starts sorting by itself and says how far it is.
    const checking = page.getByTestId('bulk-checking')
    if (await checking.isVisible().catch(() => false)) {
      await page.waitForFunction(
        () =>
          /Checking (\d+) of/.test(
            document.querySelector('[data-testid=bulk-checking]')?.textContent ?? ''
          ) &&
          Number(
            /Checking (\d+) of/.exec(
              document.querySelector('[data-testid=bulk-checking]')?.textContent ?? ''
            )?.[1]
          ) >= 6
      )
      console.log('PROGRESS', await checking.innerText())
      await both(page, '1-checking')
    }
    // 2. Done: "Cleared N agents. M need a quick yes/no." and then one question at a time.
    const headline = page.getByTestId('bulk-headline')
    await expect(headline).toBeVisible({ timeout: 120_000 })
    console.log('HEADLINE', await headline.innerText())
    console.log('FOOTER', await dlg.locator('.bd-count').innerText())
    await both(page, '2-sorted')
    // No checkboxes anywhere, and no unticked list to judge.
    expect(await dlg.locator('input[type=checkbox]').count()).toBe(0)
    const questions = /(\d+) needs? a quick|(\d+) need a quick/.exec(await headline.innerText())
    const nQ = Number(questions?.[1] ?? questions?.[2] ?? 0)
    console.log('QUESTIONS', nQ)
    if (nQ > 0) {
      const q = page.getByTestId('bulk-question')
      await expect(q).toBeVisible()
      console.log('Q1', (await q.innerText()).replace(/\n+/g, ' | '))
      await page.getByTestId('bulk-answer-show').click()
      await expect(page.getByTestId('bulk-question-details')).toBeVisible()
      await both(page, '3-question-show-me')
      await page.getByTestId('bulk-answer-show').click()
      await both(page, '3-question')
      for (let i = 0; i < nQ; i++) {
        await expect(page.getByTestId('bulk-question')).toBeVisible()
        await page.getByTestId('bulk-answer-show').click()
        console.log(
          'ASK',
          i + 1,
          (await page.getByTestId('bulk-question').innerText()).replace(/\n+/g, ' | ').slice(0, 420)
        )
        await page.getByTestId('bulk-answer-show').click()
        if (i === 2) {
          // "The same for the rest": one click settles every question left.
          await both(page, '3-question-all')
          await page.getByTestId('bulk-answer-all-delete').click()
          break
        }
        await page.getByTestId(i === 1 ? 'bulk-answer-keep' : 'bulk-answer-delete').click()
      }
      await expect(page.getByTestId('bulk-answered')).toBeVisible()
      console.log('FOOTER-AFTER', await dlg.locator('.bd-count').innerText())
      console.log('BUTTON', await page.getByTestId('bulk-delete').innerText())
      await both(page, '4-answered')
    }
    await page.getByTestId('bulk-details-toggle').click()
    await expect(page.getByTestId('bulk-detail-list')).toBeVisible()
    await both(page, '5-details')
    // Nothing is deleted here: cancel.
    await page.getByTestId('bulk-cancel').click()
    await expect(dlg).toHaveCount(0)
  } finally {
    await app.close()
  }
})
