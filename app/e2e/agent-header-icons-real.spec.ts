import { test, expect, _electron as electron, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync, copyFileSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Real data: the two icons at the top right of an opened agent (Keep going until done, Open as full
 * chat). COVE_PERF_DATA = a data_copy folder (cloned with cp -c, never written), ICONS_SHOTS=<dir>,
 * ICONS_PROJECT (default wepush), COVE_APP_OUT for an older build. Quiet launch, stand-in claude.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ICONS_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.ICONS_PROJECT ?? 'wepush'
const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: the opened agent header icons do what their tooltips say', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-icons-'))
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
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ has: page.locator('.sidebar-conductor-name', { hasText: PROJECT }) })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await page.waitForTimeout(1500)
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
    const menu = (a: string): Promise<void> =>
      app.evaluate(({ BrowserWindow }, act) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send(act)
      }, a)
    const insp = page.getByTestId('conductor-inspector').filter({ visible: true })
    const panel = page.getByTestId('conductor-panel').filter({ visible: true })
    const openOne = async (): Promise<void> => {
      await page
        .locator('[data-testid="conductor-session"] .cr-open')
        .filter({ visible: true })
        .first()
        .click()
      await expect(insp).toHaveCount(1, { timeout: 10_000 })
      await page.waitForTimeout(800)
    }

    // The keep-going icon: a switch. Say what it does and show it.
    await openOne()
    const keep = page.getByTestId('conductor-inspector-keep').filter({ visible: true })
    await shoot('1-opened-agent')
    const before = await keep.getAttribute('aria-pressed')
    await keep.click()
    await page.waitForTimeout(900)
    console.log('keep pressed', before, '->', await keep.getAttribute('aria-pressed'))
    await shoot('2-after-keep-click')
    // Their tooltips name the key.
    const tip = page.locator('.keytip, [data-keytip-tip], .key-tip').first()
    await page.mouse.move(700, 700)
    await page.waitForTimeout(300)
    await keep.hover()
    await page.waitForTimeout(900)
    await shoot('2b-keep-tooltip')
    await page.mouse.move(700, 700)
    await page.waitForTimeout(300)
    await page.getByTestId('conductor-inspector-full').filter({ visible: true }).hover()
    await page.waitForTimeout(900)
    await shoot('2c-full-tooltip')
    void tip
    // ⌥⌘K (the Go menu item) flips it, ⌘⇧O opens the chat.
    const pressedNow = await keep.getAttribute('aria-pressed')
    await menu('menu:agent-keep')
    await expect(keep).toHaveAttribute('aria-pressed', pressedNow === 'true' ? 'false' : 'true')
    await keep.click() // back to how the copy was
    await page.waitForTimeout(600)

    // The expand icon: the agent as a full chat.
    const full = page.getByTestId('conductor-inspector-full').filter({ visible: true })
    const viaKey = process.env.ICONS_KEY === '1'
    if (viaKey) await menu('menu:agent-full')
    else {
      await full.click()
      await page.getByTestId('dock-big-full').click()
    }
    await page.waitForTimeout(1500)
    const state = {
      inspector: await insp.count(),
      panel: await panel.count(),
      composer: await page.locator('textarea.easy-input:visible').count()
    }
    console.log('after expand', JSON.stringify(state))
    await shoot('3-after-expand-click')
    expect(state.inspector).toBe(0)
    expect(state.panel).toBe(0)

    // Back to the Conductor.
    await menu('menu:conductor')
    await expect(panel).toHaveCount(1, { timeout: 10_000 })
    await shoot('4-back-to-conductor')
  } finally {
    await app.close()
  }
})
