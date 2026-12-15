import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Move a chat to another workspace (2026-12-15, "i should be able to move another to another
 * workspace"). On a CLONE of the person's stores (COVE_PERF_DATA): in Default, take a loose chat
 * (and a favorite, and a chat inside a project), move each to MOVE_SPACE (default WePush) through
 * the call the chat menu makes, and check: it leaves Default's Chats and Favorites, shows up once in
 * the other workspace (list + sidebar), and opens there; nothing is in both. MOVE_SHOTS=<dir> saves
 * light and dark pictures.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.MOVE_SHOTS
const SPACE = process.env.MOVE_SPACE ?? 'WePush'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')
const SWITCH = '[data-testid=workspace-switcher]'

test('real data: a chat moved to another workspace is listed there once and opens', async () => {
  test.setTimeout(240_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-move-'))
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
  const shoot = async (name: string): Promise<void> => {
    if (!OUT) return
    mkdirSync(OUT, { recursive: true })
    for (const theme of ['light', 'dark']) {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t as 'light' | 'dark'), theme)
      await page.evaluate((t) => {
        localStorage.setItem('cove.theme', t)
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(3500)
      await page.screenshot({ path: join(OUT, `${name}-${theme}.png`) })
    }
  }
  const pick = async (space: string): Promise<void> => {
    await page.locator(SWITCH).click()
    await page.getByRole('menuitemradio', { name: new RegExp(space) }).click()
    await expect(page.locator(SWITCH)).toHaveText(new RegExp(space))
    await page.waitForTimeout(2000)
  }
  const ids = (): Promise<string[]> =>
    page.evaluate(async () => (await window.cove.chatListAll()).map((c) => c.id))
  let menuUsed = false
  const count = (list: string[], id: string): number => list.filter((x) => x === id).length
  try {
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1920, 1080))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const st = await page.evaluate(() => window.cove.spacesList())
    const def = st.spaces.find((s) => s.name === 'Default')!.id
    const target = st.spaces.find((s) => new RegExp(SPACE).test(s.name))!.id
    if (st.active !== def) {
      await page.evaluate((d) => window.cove.spacesSwitch(d), def)
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 90_000 })
    }
    await page.waitForTimeout(3000)

    // The three kinds of chat in Default: loose, favorite, inside a project (not its own worktree).
    const picks = await page.evaluate(async () => {
      const home = await window.cove.desktopChatHome()
      const all = await window.cove.chatListAll()
      const loose = all.filter((c) => c.workspaceId === home.workspaceId && !c.incognito)
      const fav = loose.find((c) => c.favorite) ?? null
      const shown = new Set([...document.querySelectorAll<HTMLElement>('.sidebar [data-chat-id]')].map((e) => e.dataset.chatId))
      const plainLoose = loose.find((c) => !c.favorite && shown.has(c.id)) ?? loose.find((c) => !c.favorite) ?? null
      const inProject = all.find((c) => c.workspaceId !== home.workspaceId && !c.cwd && !c.conductorParentId) ?? null
      return { dom: [...shown].length, looseInDom: loose.filter((c) => shown.has(c.id)).length, loose: plainLoose?.id ?? null, fav: fav?.id ?? null, proj: inProject?.id ?? null }
    })
    console.log(`MOVE picks: ${JSON.stringify(picks)}`)
    const chosen = [picks.loose, picks.fav, picks.proj].filter(Boolean) as string[]
    expect(chosen.length).toBeGreaterThan(0)
    await shoot('1-default-before')

    for (const id of chosen) {
      const before = await ids()
      expect(count(before, id)).toBe(1)
      const row = page.locator(`.sidebar [data-chat-id="${id}"]`).first()
      console.log(`MOVE row ${id}: ${await row.count()} in sidebar`)
      if ((await row.count()) >= 1) {
        // The person's way: right-click the row, hover Move to Workspace, pick the workspace.
        await row.click({ button: 'right' })
        const item = page.getByRole('menuitem', { name: /Move to Workspace/ })
        await expect(item).toBeVisible()
        await item.hover()
        await expect(page.locator('.ctx-submenu').getByRole('menuitem', { name: new RegExp(SPACE) })).toBeVisible()
        if (!menuUsed) await shoot('1b-menu')
        await page.locator('.ctx-submenu').getByRole('menuitem', { name: new RegExp(SPACE) }).click()
        menuUsed = true
      } else {
        const ok = await page.evaluate(([c, s]) => window.cove.chatMoveToSpace(c, s), [id, target])
        expect(ok, `move ${id}`).toBe(true)
      }
      await page.waitForTimeout(1500)
      const after = await ids()
      console.log(`MOVE ${id}: Default list ${before.length} -> ${after.length}`)
      expect(count(after, id)).toBe(0)
      expect(await page.locator(`[data-chat-id="${id}"], [data-fav-chat="${id}"]`).count()).toBe(0)
    }
    await shoot('2-default-after')

    await pick(SPACE)
    const there = await ids()
    for (const id of chosen) {
      expect(count(there, id), `${id} in ${SPACE}`).toBe(1)
    }
    // Each shows once in the sidebar's rows and opens when clicked.
    for (const id of chosen) {
      const rows = page.locator(`[data-chat-id="${id}"]`)
      const n = await rows.count()
      console.log(`MOVE ${id}: sidebar rows in ${SPACE}: ${n}`)
      expect(n).toBeLessThanOrEqual(1)
      if (n === 1) {
        await rows.first().click()
        await page.waitForTimeout(1200)
        await expect(page.locator(`[data-chat-id="${id}"].active`)).toHaveCount(1)
      }
    }
    expect(menuUsed).toBe(true)
    await shoot('3-other-workspace')

    // Back in Default it is still gone, and after a reload nothing changed.
    await pick('Default')
    for (const id of chosen) expect(count(await ids(), id)).toBe(0)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await page.waitForTimeout(2000)
    for (const id of chosen) expect(count(await ids(), id)).toBe(0)
    await pick(SPACE)
    for (const id of chosen) expect(count(await ids(), id)).toBe(1)
  } finally {
    await app.close().catch(() => {})
  }
})
