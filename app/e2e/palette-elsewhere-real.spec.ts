import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * ⌘K finds projects and chats of another workspace (2026-12-16, "i cannot cmd K and goes to the
 * session in another workspace? wtf?": "levantt" typed in WePush found only "Ask the wepush
 * Conductor"; levantto lives in Default). On a CLONE of the person's stores (COVE_PERF_DATA, cp -c):
 * start in XWS2_FROM's workspace, type XWS2_QUERY, expect a row for XWS2_PROJECT; open it (the
 * workspace switches); back, open a chat of another workspace by its title with Enter.
 * XWS2_SHOTS=<folder> saves light and dark. Quiet launch, a stand-in claude.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.XWS2_SHOTS
const FROM = process.env.XWS2_FROM ?? 'wepush'
const QUERY = process.env.XWS2_QUERY ?? 'levantt'
const PROJECT = process.env.XWS2_PROJECT ?? 'levantto'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: ⌘K finds and opens projects and chats of another workspace', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-xws2-'))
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
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 90_000 })
    const switcher = page.locator('[data-testid=workspace-switcher]')
    await expect(switcher).toBeAttached({ timeout: 30_000 })
    await page.evaluate(() => localStorage.setItem('cove.sidebarCollapsed', '0'))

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
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('menu:command-palette')
      })
      await page.waitForSelector('.cmdk-panel', { timeout: 5_000 })
    }
    const goTo = async (spaceId: string): Promise<void> => {
      await page.evaluate((s) => window.cove.spacesSwitch(s), spaceId)
      await page.reload()
      await page.waitForSelector('.sidebar', { state: 'attached', timeout: 90_000 })
      await page.waitForTimeout(2500)
    }

    // Start in FROM's workspace, as in the person's screenshot.
    const spaces = await page.evaluate(() => window.cove.spacesList())
    const spaceOf = async (name: string): Promise<string> => {
      const e = await page.evaluate(() => window.cove.chatElsewhere())
      const away = e.projects.find((p) => p.name === name)
      return away ? away.spaceId : spaces.active
    }
    const fromSpace = await spaceOf(FROM)
    const fromName = spaces.spaces.find((s) => s.id === fromSpace)!.name
    await goTo(fromSpace)
    await expect(switcher).toHaveText(new RegExp(fromName))

    await openPalette()
    await page.locator('.cmdk-input').fill(QUERY)
    await page.waitForTimeout(400)
    const rows = await page.locator('.cmdk-item').allInnerTexts()
    console.log('rows for', QUERY, JSON.stringify(rows.map((r) => r.replace(/\s+/g, ' '))))
    const row = page.locator('.cmdk-item', { hasText: PROJECT }).first()
    await expect(row).toBeVisible({ timeout: 5_000 })
    await shoot(`1-query-${QUERY}-in-${fromName.toLowerCase()}`)
    await row.click()
    await expect(page.locator('.cmdk-panel')).toHaveCount(0)
    await expect(switcher).not.toHaveText(new RegExp(fromName), { timeout: 8_000 })
    console.log('after open: switcher', await switcher.innerText())
    await page.waitForTimeout(1500)
    await shoot('2-project-opened')

    // Back to FROM, then open a chat of another workspace by its title.
    await goTo(fromSpace)
    await expect(switcher).toHaveText(new RegExp(fromName))
    const e1 = await page.evaluate(() => window.cove.chatElsewhere())
    const dir = await page.evaluate(() => window.cove.conductorDirectory())
    const special = new Set(dir.flatMap((c) => [c.mainChatId, ...c.agents.map((a) => a.chatId)]))
    const target = e1.chats.find(
      (c) => c.title.length > 12 && !c.conductorParentId && !special.has(c.id)
    )!
    const words = target.title.slice(0, 28)
    console.log('chat to open', target.title, 'in', target.spaceName)
    await openPalette()
    await page.locator('.cmdk-input').fill(words)
    const crow = page.locator('.cmdk-item', { hasText: words }).first()
    await expect(crow).toBeVisible({ timeout: 5_000 })
    await shoot('3-chat-query')
    await crow.click()
    await expect(switcher).toHaveText(new RegExp(target.spaceName), { timeout: 8_000 })
    await page.waitForTimeout(1500)
    const shown = await page.evaluate((t) => document.body.innerText.includes(t), words)
    console.log('chat title on screen', shown)
    expect(shown).toBe(true)
    await shoot('4-chat-opened')
  } finally {
    await app.close().catch(() => {})
  }
})
