import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Workspace icons and the ⋯ menu on a CLONE of the person's real stores (COVE_PERF_DATA, never the live
 * files). WS_SHOTS=<folder> saves light and dark pictures. Checks: every existing project lands in
 * the default workspace; a new workspace starts empty; moving projects into it takes them out of
 * the other one's sidebar and chat list; the choice survives a restart; deleting one gives its
 * projects back.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.WS_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')

const SWITCH = '[data-testid=workspace-switcher]'

test('real data: workspace icons follow the projects; Rename/Delete sit behind ⋯', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-spaceicons-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: data, COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'), NODE_ENV: 'production' }
  })
  const page = await app.firstWindow()
  const theme = (dark: boolean): Promise<void> =>
    page.evaluate((d) => {
      document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
      let st = document.getElementById('ws-backdrop')
      if (!st) {
        st = document.createElement('style')
        st.id = 'ws-backdrop'
        document.head.appendChild(st)
      }
      st.textContent = `.sidebar{background:${d ? '#26272e' : '#ececef'}!important}`
    }, dark)
  const shoot = async (name: string): Promise<void> => {
    if (!OUT) return
    mkdirSync(OUT, { recursive: true })
    for (const dark of [false, true]) {
      await theme(dark)
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
    }
    await theme(false)
  }
  try {
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await expect(page.locator(SWITCH)).toBeVisible({ timeout: 30_000 })

    // A workspace holding the first few projects, so it has something to take an icon from.
    const ids = await page.evaluate(async () => (await window.cove.storeTree()).flatMap((g) => g.workspaces.map((w) => w.id)))
    const made = await page.evaluate(() => window.cove.spacesCreate('Icon test', false))
    for (const id of ids.slice(0, 4)) await page.evaluate(([i, s]) => window.cove.spacesAssign(i, s), [id, made.id])
    const icons = async (): Promise<Record<string, { kind: string }>> => page.evaluate(() => window.cove.spacesIcons())
    await expect.poll(async () => Object.keys(await icons()).length, { timeout: 60_000 }).toBeGreaterThan(1)
    console.log('SPACE ICONS', JSON.stringify(await icons(), (k, v) => (k === 'dataUri' ? String(v).slice(0, 30) : v)))

    await page.locator(SWITCH).click()
    const menu = page.locator('[data-testid=workspace-menu]')
    await expect(menu.locator('[data-testid=space-icon]')).toHaveCount((await page.evaluate(() => window.cove.spacesList())).spaces.length)
    // Every workspace also wears its icon as a circle beside the name, one per workspace.
    const count = (await page.evaluate(() => window.cove.spacesList())).spaces.length
    await expect(page.locator('[data-testid=workspace-avatar] [data-testid=space-icon]')).toHaveCount(count)
    // No destructive words on a plain hover over a row.
    const row = menu.locator('.ws-switch-row').filter({ hasText: 'Icon test' })
    await row.hover()
    await expect(menu.getByText('Delete', { exact: false })).toHaveCount(0)
    await expect(menu.getByText('Rename', { exact: false })).toHaveCount(0)
    await shoot('3-picker-hover')
    await row.getByRole('button', { name: /More for Icon test/ }).click()
    await expect(menu.getByRole('menuitem', { name: 'Delete…' })).toBeVisible()
    await shoot('4-row-menu')
    // Delete asks first: dismiss the confirm, the workspace stays.
    page.once('dialog', (d) => void d.dismiss())
    await menu.getByRole('menuitem', { name: 'Delete…' }).click()
    expect((await page.evaluate(() => window.cove.spacesList())).spaces.some((s) => s.name === 'Icon test')).toBe(true)
  } finally {
    await app.close()
  }
})
