import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Workspaces (work / hobby) on a CLONE of the person's real stores (COVE_PERF_DATA, never the live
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

test('real data: workspaces keep work and hobby apart', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-spaces-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const launch = (): ReturnType<typeof electron.launch> =>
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
  const theme = (page: Page, dark: boolean): Promise<void> =>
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
  const shoot = async (page: Page, name: string): Promise<void> => {
    if (!OUT) return
    mkdirSync(OUT, { recursive: true })
    for (const dark of [false, true]) {
      await theme(page, dark)
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
    }
    await theme(page, false)
  }
  const rows = (page: Page): Promise<number> => page.locator('.sidebar-item-wrap').count()
  const treeIds = (page: Page): Promise<string[]> =>
    page.evaluate(async () => (await window.cove.storeTree()).flatMap((g) => g.workspaces.map((w) => w.id)))
  const open = async (): Promise<{ app: Awaited<ReturnType<typeof launch>>; page: Page }> => {
    const app = await launch()
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await expect(page.locator(SWITCH)).toBeVisible({ timeout: 30_000 })
    return { app, page }
  }

  let { app, page } = await open()
  try {
    await page.waitForTimeout(2500)
    const all = await rows(page)
    const allIds = await treeIds(page)
    const chats = await page.evaluate(async () => (await window.cove.chatListAll()).length)
    console.log('WS before: project rows', all, 'projects', allIds.length, 'chats', chats)
    expect(all).toBeGreaterThan(5)
    await expect(page.locator(SWITCH)).toHaveText(/Default/)
    await shoot(page, '1-default')

    // New workspace "E2E Space" through the real menu: starts empty, becomes the one on screen.
    await page.locator(SWITCH).click()
    await shoot(page, '2-menu')
    await page.getByText('+ New workspace…').click()
    await page.getByPlaceholder('Name, e.g. WePush').fill('E2E Space')
    await page.keyboard.press('Enter')
    await expect(page.locator(SWITCH)).toHaveText(/E2E Space/)
    await page.waitForTimeout(1200)
    expect(await rows(page)).toBe(0)
    // Chats that belong to no project (the desktop's own) are in every workspace.
    expect(
      await page.evaluate(async () => (await window.cove.chatListAll()).filter((c) => c.workspaceId !== '__desktop_chat__').length)
    ).toBe(0)
    await shoot(page, '2b-empty')

    const state = await page.evaluate(() => window.cove.spacesList())
    const wep = state.active
    const def = state.spaces.find((s) => s.name === 'Default')!.id
    await page.evaluate((d) => window.cove.spacesSwitch(d), def)
    await page.waitForTimeout(1000)
    expect((await treeIds(page)).length).toBe(allIds.length)
    const moved = allIds.slice(0, 3)
    for (const id of moved) await page.evaluate(([i, s]) => window.cove.spacesAssign(i, s), [id, wep])
    await page.waitForTimeout(1200)
    expect(await rows(page)).toBe(all - 3)
    await shoot(page, '3-default-after-move')

    await page.locator(SWITCH).click()
    await page.getByRole('menuitemradio', { name: /E2E Space/ }).click()
    await page.waitForTimeout(1500)
    expect(await rows(page)).toBe(3)
    await shoot(page, '4-wepush')
    const wepChats = await page.evaluate(async () => (await window.cove.chatListAll()).map((c) => c.workspaceId))
    console.log('WS wepush chats', wepChats.length)
    expect(wepChats.every((w) => moved.includes(w) || w === '__desktop_chat__')).toBe(true)

    // Rename in the menu, then a restart: the workspace on screen is remembered.
    await page.locator(SWITCH).click()
    await page.locator('.ws-switch-row', { hasText: 'E2E Space' }).hover()
    await page.locator('[aria-label="More for E2E Space"]').click()
    await page.getByRole('menuitem', { name: 'Rename…', exact: true }).click()
    await page.locator('.ws-switch-input').fill('E2E Space Work')
    await page.keyboard.press('Enter')
    await expect(page.locator(SWITCH)).toHaveText(/E2E Space Work/)
    await app.close()
    ;({ app, page } = await open())
    await expect(page.locator(SWITCH)).toHaveText(/E2E Space Work/)
    await page.waitForTimeout(1500)
    expect(await rows(page)).toBe(3)

    // Deleting it sends the projects back to the one left; nothing is lost.
    const st2 = await page.evaluate(() => window.cove.spacesList())
    await page.evaluate((id) => window.cove.spacesDelete(id), st2.active)
    await page.waitForTimeout(1500)
    expect(await rows(page)).toBe(all)
    await expect(page.locator(SWITCH)).toHaveText(/Default/)
  } finally {
    await app.close().catch(() => {})
  }
})
