import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Favorites stay in the workspace on screen (2026-12-15, "did we fix the favorite still mixed up
 * between workspace?"). On a CLONE of the person's stores (COVE_PERF_DATA): start in Default, switch to
 * another workspace (FAV_SPACE, default WePush) with the real menu, then New chat, switch back and
 * forth, reload. Every Favorites row must be a chat of the workspace on screen (chatListAll is
 * scoped by main). Projects of the other workspace stay parked with their chats in memory: that is
 * what leaked. A click on a row opens that chat. FAV_SHOTS=<dir> saves pictures (light).
 * FAV_EXPECT=0 records an old build without failing.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FAV_SHOTS
const SPACE = process.env.FAV_SPACE ?? 'WePush'
const STRICT = process.env.FAV_EXPECT !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')
const SWITCH = '[data-testid=workspace-switcher]'

test('real data: Favorites show only the workspace on screen', async () => {
  test.setTimeout(240_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-favs-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  // The person may keep the sidebar folded; this test needs it shown (the clone only).
  execFileSync('sqlite3', [join(data, 'cove.db'), "UPDATE kv SET value = '0' WHERE key = 'cove.sidebarCollapsed'"])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: data, COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'), NODE_ENV: 'production' }
  })
  const page = await app.firstWindow()
  const shoot = async (name: string, quick = false, reinject?: () => Promise<void>): Promise<void> => {
    if (!OUT) return
    mkdirSync(OUT, { recursive: true })
    for (const theme of ['light', 'dark']) {
      // The sidebar is see-through over the desktop; a hidden test window has none, so give it the Mac's tone.
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
        let st = document.getElementById('fav-backdrop')
        if (!st) {
          st = document.createElement('style')
          st.id = 'fav-backdrop'
          document.head.appendChild(st)
        }
        st.textContent = `.sidebar{background:${t === 'dark' ? '#26272e' : '#ececef'}!important}`
      }, theme)
      // A quick shot puts the in-memory chats back after the theme change: the window's own refresh
      // clears them within about a second, and the second theme's shot comes later than that.
      if (reinject) await reinject()
      await page.waitForTimeout(quick ? 150 : 300)
      await page.screenshot({ path: join(OUT, `${name}-${theme}.png`) })
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  }
  const leaks = async (step: string, wait = 1500): Promise<string[]> => {
    await page.waitForTimeout(wait)
    const r = await page.evaluate(async () => {
      const mine = new Set((await window.cove.chatListAll()).map((c) => c.id))
      const rows = [...document.querySelectorAll<HTMLElement>('[data-fav-chat]')]
      return {
        shown: rows.length,
        foreign: rows.filter((e) => !mine.has(e.dataset.favChat!)).map((e) => e.innerText.split('\n')[0])
      }
    })
    console.log(`FAV ${step}: ${r.shown} rows, from another workspace: ${JSON.stringify(r.foreign)}`)
    if (STRICT) expect(r.foreign, step).toEqual([])
    return r.foreign
  }
  // Rows on screen vs the chats main lists for this workspace (chatListAll is scoped; the window's memory is not).
  const leaksInMemory = (step: string): Promise<string[]> => leaks(step, 100)
  try {
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.e2e', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1920, 1080))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const st = await page.evaluate(() => window.cove.spacesList())
    const def = st.spaces.find((s) => s.name === 'Default')!.id
    if (st.active !== def) {
      await page.evaluate((d) => window.cove.spacesSwitch(d), def)
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 90_000 })
    }
    await page.waitForTimeout(3000)
    await leaks('Default at start')
    // The favorite chats of Default's projects, as the window holds them in memory.
    const heldFavs = await page.evaluate(() => {
      const st = (window as unknown as { __store: { getState(): { chats: Record<string, unknown[]> } } }).__store.getState()
      return Object.entries(st.chats).filter(([w, l]) => w !== '__desktop_chat__' && (l as { favorite?: number }[]).some((c) => c.favorite))
    })
    console.log('FAV chats held in memory for projects with favorites:', heldFavs.length)
    await shoot('1-default')

    // A click on a Favorites row opens that chat: exactly one row selected, no new chat made.
    // (The person's 2026-12-15 picture: three rows lit, a stray "Hello!" chat under Chats.)
    const clickCheck = async (step: string, every = false): Promise<void> => {
      const rows = page.locator('[data-fav-chat]')
      const n = await rows.count()
      const space = (await page.locator(SWITCH).innerText()).trim()
      const pick = every ? [...Array(n).keys()] : [Math.min(1, n - 1), n - 1].filter((x) => x >= 0)
      for (const i of pick) {
        const before = await page.evaluate(async () => (await window.cove.chatListAll()).length)
        const row = rows.nth(i)
        const id = await row.getAttribute('data-fav-chat')
        const title = (await row.locator('.activity-row').innerText()).split('\n')[0]
        await row.locator('.activity-row').click()
        await page.waitForTimeout(1200)
        const after = await page.evaluate(async () => (await window.cove.chatListAll()).length)
        const lit = await page.locator('[data-fav-chat] .activity-row.on').count()
        const mineLit = await page.locator(`[data-fav-chat="${id}"] .activity-row.on`).count()
        const spaceAfter = (await page.locator(SWITCH).innerText()).trim()
        // The chat on screen: the visible desk is that chat's (data-desk = its chat id).
        const onScreen = await page.evaluate(
          (want) =>
            [...document.querySelectorAll<HTMLElement>('[data-desk]')].some(
              (d) => d.dataset.desk === want && d.offsetParent !== null && d.getBoundingClientRect().width > 200
            ),
          id
        )
        console.log(
          `FAV ${step} click #${i} "${title}": lit ${lit}, clicked lit ${mineLit}, chats ${before} -> ${after}, workspace ${space} -> ${spaceAfter}, on screen ${onScreen}`
        )
        if (STRICT) {
          expect(lit, `${step} ${title}`).toBe(1)
          expect(mineLit, `${step} ${title}`).toBe(1)
          expect(after, `${step} ${title}`).toBe(before)
          expect(spaceAfter, `${step} ${title}`).toBe(space)
          expect(onScreen, `${step} ${title} on screen`).toBe(true)
        }
        if (OUT && every && i === 1) await shoot(`3b-${step}-after-click-${i}`)
      }
    }
    await clickCheck('Default')
    await shoot('1b-default-after-click')

    // To the other workspace through the real menu.
    await page.locator(SWITCH).click()
    await page.getByRole('menuitemradio', { name: new RegExp(SPACE) }).click()
    await expect(page.locator(SWITCH)).toHaveText(new RegExp(SPACE))
    await leaks(`${SPACE} after switch`)
    await shoot(`2-${SPACE}-after-switch`)

    await page
      .locator('[aria-label="New chat"]:visible')
      .or(page.getByText('New chat, no project needed'))
      .first()
      .dispatchEvent('click')
    await leaks(`${SPACE} after New chat`)
    await clickCheck(SPACE, true)
    await shoot(`3-${SPACE}-after-new-chat`)

    await page.locator(SWITCH).click()
    await page.getByRole('menuitemradio', { name: /Default/ }).click()
    await leaks('Default again')
    await page.locator(SWITCH).click()
    await page.getByRole('menuitemradio', { name: new RegExp(SPACE) }).click()
    await leaks(`${SPACE} again`)

    // A workspace made just now, empty (the person's "new workspace" case), by the real menu path: it
    // switches to it; then back to Default and to it again, then the chats-only view (no project).
    const fresh = await page.evaluate(() => window.cove.spacesCreate('Fresh e2e', true))
    await page.waitForTimeout(1500)
    await leaks('a new empty workspace')
    // Other projects' chats left in memory (parked, or loaded before the switch) must not leak in.
    const inject = (): Promise<void> => page.evaluate((held) => {
      const st = (window as unknown as { __store: { setState(f: (s: { chats: Record<string, unknown[]> }) => unknown): void } }).__store
      // Once as they are (parked or not), once under a project id main no longer parks.
      const ghosts = (held as [string, { id: string; workspaceId: string }[]][]).map(([w, l]) => [
        `${w}-left-over`,
        l.map((c) => ({ ...c, id: `${c.id}-left-over`, workspaceId: `${w}-left-over` }))
      ])
      st.setState((s) => ({
        chats: { ...s.chats, ...Object.fromEntries(held as [string, unknown[]][]), ...Object.fromEntries(ghosts) }
      }))
    }, heldFavs)
    await inject()
    expect(heldFavs.length).toBeGreaterThan(0)
    await leaksInMemory('a new empty workspace with other projects\' chats left in memory')
    await shoot('5b-empty-with-other-chats-in-memory', true, inject)
    await shoot('5-new-empty-workspace')
    await page.evaluate((d) => window.cove.spacesSwitch(d), def)
    await leaks('Default after the new one')
    await page.evaluate((d) => window.cove.spacesSwitch(d), fresh.id)
    await leaks('the new empty one again')
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await leaks('the new empty one after reload')
    await shoot('6-new-empty-after-reload')
    await page.evaluate((d) => window.cove.spacesSwitch(d), st.spaces.find((x) => x.name === SPACE)!.id)
    await leaks(`${SPACE} after the new one`)

    await page.evaluate(() => window.cove.favoritesSweep())
    await leaks(`${SPACE} after the daily sweep`)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await leaks(`${SPACE} after reload`)
    await shoot(`4-${SPACE}-after-reload`)
  } finally {
    await app.close().catch(() => {})
  }
})
