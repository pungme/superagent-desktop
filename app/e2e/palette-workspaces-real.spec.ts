import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * ⌘K across workspaces (2026-12-14, "cmd k in another workspace and try to go to a conductor in
 * another workspace doesnt work"), on a CLONE of the person's real stores (COVE_PERF_DATA, cloned
 * with cp -c, never written). Two Conductors are split over two workspaces (Default + WePush); from
 * one, ⌘K opens the other's Conductor (a click on its row) and one of its agents (Enter), and each
 * must switch the workspace and show it. XWS_SHOTS=<folder> saves before/after, light and dark.
 * Launched through quiet-launch.cjs (no window on screen, events go to the hidden test window only);
 * a stand-in claude.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.XWS_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: ⌘K opens a Conductor and an agent of another workspace', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-xws-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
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
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const switcher = page.locator('[data-testid=workspace-switcher]')
    await expect(switcher).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(2000)

    const theme = (dark: boolean): Promise<void> =>
      page.evaluate((d) => {
        document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        window.cove.setTheme?.(d ? 'dark' : 'light')
      }, dark)
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
    }
    const openPalette = async (): Promise<void> => {
      // The menu's accelerator (a quiet run's window is never focused for a real ⌘K).
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('menu:command-palette')
      })
      await page.waitForSelector('.cmdk-panel', { timeout: 5_000 })
      await expect(page.locator('.cmdk-item[data-kind="conductor"]').first()).toBeVisible({
        timeout: 5_000
      })
    }
    const sidebarHas = (name: string): Promise<number> =>
      page.locator('.sidebar-conductor-name', { hasText: name }).count()

    // Two Conductors with agents; B moves into a new workspace "WePush", A stays in Default.
    const dir = await page.evaluate(() => window.cove.conductorDirectory())
    const withAgents = dir
      .filter((c) => c.agents.some((a) => a.state !== 'closed'))
      .sort((x, y) => y.agents.length - x.agents.length)
    expect(withAgents.length).toBeGreaterThan(1)
    const A = withAgents[1]
    const B = withAgents[0]
    console.log('A', A.name, A.agents.length, 'B', B.name, B.agents.length)
    const st = await page.evaluate(() => window.cove.spacesCreate('WePush', false))
    await page.evaluate(([i, s]) => window.cove.spacesAssign(i, s), [B.workspaceId, st.id])
    await page.waitForTimeout(1200)
    await expect(switcher).toHaveText(/Default/)
    expect(await sidebarHas(A.name)).toBeGreaterThan(0)
    expect(await sidebarHas(B.name)).toBe(0) // B lives in the other workspace

    // 1. In Default (A's Conductor open), ⌘K, pick B's Conductor: a click on its row.
    await page.locator('.sidebar-conductor-name', { hasText: A.name }).first().click()
    await page.waitForTimeout(800)
    await openPalette()
    await page.locator('.cmdk-input').fill(B.name)
    const row = page.locator('.cmdk-item[data-kind="conductor"]', { hasText: B.name }).first()
    await expect(row).toBeVisible({ timeout: 5_000 })
    await shoot('1-before-palette-in-default')
    await row.click()
    await expect(switcher).toHaveText(/WePush/, { timeout: 8_000 })
    await expect(
      page.locator('.sidebar-conductor-name', { hasText: B.name }).first()
    ).toBeVisible({ timeout: 8_000 })
    expect(await sidebarHas(A.name)).toBe(0)
    await expect(page.locator('.cmdk-panel')).toHaveCount(0)
    // The Conductor view is on screen: its agents list beside Main's chat.
    await expect(
      page.locator('.cd-tree, .cd-compact-col, [data-testid=conductor-session]').filter({ visible: true }).first()
    ).toBeVisible({ timeout: 10_000 })
    await page.waitForTimeout(800)
    await shoot('2-after-conductor-of-wepush-open')

    // 2. In WePush: ⌘K, pick an agent of A (Default) with the keyboard (Enter).
    const agent = A.agents.find((a) => a.state !== 'closed')!
    await openPalette()
    await page.locator('.cmdk-input').fill(agent.title)
    const arow = page.locator('.cmdk-item[data-kind="agent"]', { hasText: agent.title }).first()
    await expect(arow).toBeVisible({ timeout: 5_000 })
    await shoot('3-before-palette-in-wepush')
    const idx = Number(await arow.getAttribute('data-idx'))
    for (let i = 0; i < idx; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(switcher).toHaveText(/Default/, { timeout: 8_000 })
    await expect(
      page.locator('.sidebar-conductor-name', { hasText: A.name }).first()
    ).toBeVisible({ timeout: 8_000 })
    expect(await sidebarHas(B.name)).toBe(0)
    await expect(page.locator('.cmdk-panel')).toHaveCount(0)
    await page.waitForTimeout(1500)
    // The agent's own chat is the one shown: its title is in the desk header / transcript area.
    const shown = await page.evaluate(
      (t) => document.body.innerText.includes(t),
      agent.title
    )
    console.log('agent title on screen', shown)
    expect(shown).toBe(true)
    await shoot('4-after-agent-of-default-open')
  } finally {
    await app.close().catch(() => {})
  }
})
