import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Settings → Agents on a COPY of real stores (COVE_PERF_DATA, with the user's accounts.json copied in
 * and its tokens blanked). Opt-in: AGENTS_SHOTS=<folder>, AGENTS_TAG=before|after, COVE_APP_OUT=<out of
 * another build> for the "before" pictures (AGENTS_CHECK=0 only draws them: the old markup has no menu).
 * Takes light and dark, at 1440 and at a narrow window, and with the "…" menu open.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.AGENTS_SHOTS
const TAG = process.env.AGENTS_TAG ?? 'after'
const CHECK = process.env.AGENTS_CHECK !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.332 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'admin+claude@songpush.com', subscriptionType: 'team' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and AGENTS_SHOTS')

test('real data: Settings → Agents, light and dark', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-agents-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
      COVE_PERF_DATA: DATA!,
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
    const size = (w: number, h: number): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, [a, b]) => BrowserWindow.getAllWindows()[0].setSize(a, b),
        [w, h]
      )
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    const theme = (d: boolean): Promise<void> =>
      page.evaluate(
        (x) => document.documentElement.setAttribute('data-theme', x ? 'dark' : 'light'),
        d
      )
    await page.click('.sidebar-settings[title="Settings"]')
    await page.click('.settings-nav-item:has-text("Agents")')
    await expect(page.locator('.settings-accounts')).toBeVisible()
    await expect(
      page.locator('.settings-accounts-provider').first().locator('.settings-account').first()
    ).toBeVisible()
    await page.waitForTimeout(3500)
    const content = page.locator('.settings-content')
    const shoot = async (name: string): Promise<void> => {
      await page.waitForTimeout(250)
      await content.screenshot({ path: join(OUT!, `${TAG}-${name}.png`) })
    }
    // Everything on the page, one tall picture per theme.
    await size(1440, 2300)
    for (const dark of [false, true]) {
      await theme(dark)
      await shoot(`full-${dark ? 'dark' : 'light'}`)
    }
    // The first screen of it, as the person sees it.
    await size(1440, 900)
    await theme(false)
    await page.screenshot({ path: join(OUT!, `${TAG}-view-light.png`) })
    await theme(true)
    await page.screenshot({ path: join(OUT!, `${TAG}-view-dark.png`) })
    // Narrow.
    await size(900, 1800)
    for (const dark of [false, true]) {
      await theme(dark)
      await shoot(`narrow-${dark ? 'dark' : 'light'}`)
    }
    await size(1440, 1400)
    if (CHECK) {
      // No account's text is cut: its detail line, meters and chips fit their box.
      const cut = await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            '.settings-account-detail, .settings-usage-reset, .settings-account-chip, .settings-account-note > span'
          )
        ]
          .filter((e) => e.scrollWidth > e.clientWidth + 1)
          .map((e) => e.textContent)
      )
      expect(cut).toEqual([])
      // The menu: order and removal behind one button.
      const row = page
        .locator('.settings-accounts-provider')
        .first()
        .locator('.settings-account', { hasText: 'wepush-team' })
      await row.getByRole('button', { name: /^More for/ }).click()
      await expect(page.getByRole('menuitem', { name: 'Use first' })).toBeVisible()
      await expect(page.getByRole('menuitem', { name: 'Remove account' })).toBeVisible()
      await theme(false)
      await shoot('menu-light')
      await theme(true)
      await shoot('menu-dark')
      await page.locator('.settings-page-head').click()
      await expect(page.getByRole('menuitem', { name: 'Use first' })).toHaveCount(0)
      // Use first really reorders (the same call the old button made).
      const name = await row.locator('.settings-account-name').textContent()
      await row.getByRole('button', { name: /^More for/ }).click()
      await page.getByRole('menuitem', { name: 'Use first' }).click()
      await expect(
        page
          .locator('.settings-accounts-provider')
          .first()
          .locator('.settings-account-name')
          .first()
      ).toHaveText(name!)
    }
  } finally {
    await app.close()
  }
})
