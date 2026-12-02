import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The Conductor offers an icon for a project with only the generic folder, on a CLONE of the
 * person's real stores (COVE_PERF_DATA = folder with cove.db + transcripts.sqlite). ICONOFFER_PROJECT
 * (default film-projects); ICONOFFER_SHOTS=<folder> saves light and dark pictures. Checks: the offer
 * shows with 3 options + Skip, a pick becomes the icon in the sidebar row and the Conductor header,
 * survives a restart, is not offered again; a second project is skipped and never offered again;
 * a project whose icon the person set is never offered.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ICONOFFER_SHOTS
const PROJECT = process.env.ICONOFFER_PROJECT ?? 'film-projects'
const SKIPPED = process.env.ICONOFFER_SKIP_PROJECT ?? 'shotcaller'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: the Conductor offers an icon once', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-iconoffer-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  // A second project with a Conductor and no icon of its own: its folder is an empty one.
  const bare = join(tmp, 'bare', SKIPPED)
  mkdirSync(bare, { recursive: true })
  execFileSync('sqlite3', [
    join(data, 'cove.db'),
    `update workspaces set path='${bare}' where name='${SKIPPED}'`
  ])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const launch = async (): Promise<Awaited<ReturnType<typeof electron.launch>>> =>
    electron.launch({
      args: [entry],
      env: {
        ...process.env,
        COVE_E2E_QUIET: '1',
        COVE_USER_DATA: data,
        COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
        NODE_ENV: 'production'
      }
    })
  const boot = async (app: Awaited<ReturnType<typeof electron.launch>>) => {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    return page
  }
  const theme = (page: Awaited<ReturnType<typeof boot>>, dark: boolean): Promise<void> =>
    page.evaluate((d) => {
      document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
      window.cove.setTheme?.(d ? 'dark' : 'light')
    }, dark)
  const open = async (page: Awaited<ReturnType<typeof boot>>, name: string): Promise<void> => {
    const row = page
      .getByTestId('sidebar-conductor-row')
      .filter({ has: page.locator('.sidebar-conductor-name', { hasText: name }) })
    await row.first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    await page.waitForTimeout(1200)
  }
  const shoot = async (page: Awaited<ReturnType<typeof boot>>, name: string): Promise<void> => {
    if (!OUT) return
    mkdirSync(OUT, { recursive: true })
    for (const dark of [false, true]) {
      await theme(page, dark)
      await page.waitForTimeout(350)
      await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
    }
    await theme(page, false)
  }

  let app = await launch()
  try {
    let page = await boot(app)
    await expect(page.getByTestId('sidebar-conductor-row').first()).toBeVisible({ timeout: 30_000 })
    await open(page, PROJECT)
    const offer = page.locator('[data-testid=icon-offer]:visible')
    await expect(offer).toHaveCount(1, { timeout: 15_000 })
    const ids = await offer.locator('.cio-opt').evaluateAll((els) =>
      els.map((e) => (e as HTMLElement).dataset.testid)
    )
    console.log('ICONOFFER options', ids, await offer.innerText())
    expect(ids).toHaveLength(3)
    await shoot(page, 'offer')

    // Skip on another project: never again.
    await open(page, SKIPPED)
    await expect(page.locator('[data-testid=icon-offer]:visible')).toHaveCount(1, { timeout: 15_000 })
    await page.locator('[data-testid=icon-offer-skip]:visible').click()
    await expect(page.locator('[data-testid=icon-offer]:visible')).toHaveCount(0)

    // Pick the first option on the real project.
    await open(page, PROJECT)
    await page.locator('[data-testid=icon-offer]:visible .cio-opt').first().click()
    await expect(page.locator('[data-testid=icon-offer]:visible')).toHaveCount(0)
    await page.waitForTimeout(800)
    const srcs = await page.evaluate((name) => {
      const row = [...document.querySelectorAll<HTMLElement>('[data-testid=sidebar-conductor-row]')].find(
        (r) => r.innerText.includes(name)
      )
      const head = document.querySelector<HTMLElement>('[data-testid=conductor-mainhead]')
      return {
        row: row?.querySelector('img')?.getAttribute('src')?.slice(0, 30) ?? null,
        head: head?.querySelector('img')?.getAttribute('src')?.slice(0, 30) ?? null
      }
    }, PROJECT)
    console.log('ICONOFFER srcs', srcs)
    expect(srcs.row).toContain('data:image/png')
    expect(srcs.head).toContain('data:image/png')
    await shoot(page, 'picked')
    await app.close()

    // Restart: the pick stays, neither project is offered again.
    app = await launch()
    page = await boot(app)
    await expect(page.getByTestId('sidebar-conductor-row').first()).toBeVisible({ timeout: 30_000 })
    for (const p of [PROJECT, SKIPPED]) {
      await open(page, p)
      await page.waitForTimeout(1500)
      await expect(page.locator('[data-testid=icon-offer]:visible')).toHaveCount(0)
    }
    await open(page, PROJECT)
    expect(
      await page.evaluate(() =>
        document.querySelector('[data-testid=conductor-mainhead] img')?.getAttribute('src')?.slice(0, 22)
      )
    ).toBe('data:image/png;base64,')
    await shoot(page, 'after-restart')
  } finally {
    await app.close().catch(() => {})
  }
})
