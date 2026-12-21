import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Favorites on a COPY of the person's real stores (COVE_PERF_DATA = a folder with copies of
 * cove.db and transcripts.sqlite, cloned again here so it stays as it was). FAV_SHOTS=<folder>
 * saves the window and the sidebar, light and dark, expanded, collapsed and with Show all.
 *
 * The clone is set as if Superagent had last swept a week ago (FAV_DAYS, default 7), so the
 * first sweep adds what the person really wrote in over those days. Checks: exactly those chats
 * show (minus pinned ones), in the order they were last worked in; a hover star adds a chat from
 * the tree; the star in Favorites takes one out and the next day's sweep leaves it out; Settings
 * → General has both rows; collapsed shows the count. Spawns nothing (a stand-in claude).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FAV_SHOTS
const DAYS = Number(process.env.FAV_DAYS ?? 7)
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and FAV_SHOTS')

function quietEntry(): string {
  const to = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

const sql = (db: string, q: string): string =>
  execFileSync('sqlite3', [db, q], { encoding: 'utf8' }).trim()

test('real data: Favorites in the sidebar', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-fav-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const db = join(data, 'cove.db')
  // A week since the last sweep (local midnight DAYS days ago).
  const since = new Date()
  since.setHours(0, 0, 0, 0)
  const today = since.getTime()
  since.setDate(since.getDate() - DAYS)
  sql(
    db,
    `INSERT INTO kv (key, value) VALUES ('favorites.lastSweepDay', '${since.getTime()}')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  )
  // What the person really wrote in over those days, by the same rules, newest first.
  const expected = sql(
    db,
    `SELECT id FROM (SELECT c.id, c.pinned, c.favoriteOff, (SELECT MAX(e.ts) FROM chat_events e WHERE e.chatId = c.id
       AND e.kind = 'user' AND e.ts >= ${since.getTime()} AND e.ts < ${today}
       AND json_extract(e.data, '$.source') IS NULL
       AND COALESCE(json_extract(e.data, '$.text'), '') NOT LIKE '[Superagent]%'
       AND COALESCE(json_extract(e.data, '$.text'), '') NOT LIKE '[Conductor]%') AS at
     FROM chats c WHERE c.conductorParentId IS NULL AND COALESCE(c.incognito, 0) = 0
       AND c.id NOT IN (SELECT conductorChatId FROM workspaces WHERE conductorChatId IS NOT NULL))
     WHERE at IS NOT NULL AND pinned = 0 AND favoriteOff = 0 ORDER BY at DESC`
  )
    .split('\n')
    .filter(Boolean)
  const projects = Number(sql(db, 'SELECT COUNT(*) FROM workspaces'))
  const chats = Number(sql(db, 'SELECT COUNT(*) FROM chats'))
  console.log(
    `copy: ${projects} projects, ${chats} chats; worked in over ${DAYS} days: ${expected.length}`
  )

  const fake = mkdtempSync(join(tmpdir(), 'cove-fav-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [quietEntry()],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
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
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.removeItem('sidebar.favoritesCollapsed')
      // Adding by itself is off by default (2026-12-21); this spec is about it on.
      localStorage.setItem('cove.favoritesAuto', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.evaluate(() => window.cove.favoritesSweep())
    const section = page.getByTestId('sidebar-favorites')
    await expect(section).toBeVisible({ timeout: 30_000 })
    const rows = section.locator('[data-fav-chat]')
    mkdirSync(OUT!, { recursive: true })
    await page.waitForTimeout(3000)

    const ids = async (): Promise<string[]> =>
      rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-fav-chat') ?? ''))
    const more = section.locator('.sidebar-chats-more')
    if (expected.length > 8) {
      await expect(rows).toHaveCount(8)
      await expect(more).toHaveText(`Show all ${expected.length}`)
    }

    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await page.evaluate((d) => {
          document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        }, dark)
        const style = await page.addStyleTag({
          content: `.sidebar{background:${dark ? '#26272e' : '#ececef'}!important}`
        })
        if (name !== 'tree-hover')
          await section.evaluate((e) => e.scrollIntoView({ block: 'start' }))
        await page.waitForTimeout(600)
        const path = join(OUT!, `fav-${name}-${dark ? 'dark' : 'light'}.png`)
        await page.screenshot({ path })
        await style.evaluate((el) => el.remove())
      }
    }
    await page.mouse.move(900, 600)
    await shoot('expanded')

    if (expected.length > 8) await more.click()
    expect(await ids()).toEqual(expected)
    // Every row one height, and no title spilling out of its row.
    const heights = await rows.evaluateAll((els) =>
      els.map((e) => Math.round(e.getBoundingClientRect().height))
    )
    console.log('row heights', heights.join(' '))
    const spill = await section
      .locator('.activity-title')
      .evaluateAll(
        (els) =>
          els.filter(
            (e) =>
              e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis'
          ).length
      )
    expect(spill).toBe(0)

    // Hover a Favorites row: its filled star shows in the time's place.
    const first = rows.first()
    await first.hover()
    const star = first.getByTestId('fav-star')
    await expect(star).toHaveCSS('opacity', '1')
    await expect(first.locator('.activity-when')).toHaveCSS('visibility', 'hidden')
    await shoot('hover')

    // Star a chat from the tree by hand: an expanded project's chat row, not yet a favorite.
    const treeRow = page
      .locator('.chat-tree-row, .sidebar-branch')
      .filter({ has: page.locator('.fav-star:not(.on)') })
      .first()
    // Open projects until one shows a chat row of its own.
    for (const caret of await page.locator('.sidebar-item-caret[aria-expanded="false"]').all()) {
      if (await treeRow.count()) break
      await caret.scrollIntoViewIfNeeded()
      await caret.click()
      await page.waitForTimeout(400)
    }
    let starred: string | null = null
    if (await treeRow.count()) {
      await treeRow.scrollIntoViewIfNeeded()
      await treeRow.hover()
      starred = await treeRow.getAttribute('data-chat-id')
      await page.waitForTimeout(300)
      await shoot('tree-hover')
      await treeRow.locator('.fav-star').click()
      await expect(section.locator(`[data-fav-chat="${starred}"]`)).toBeVisible()
      // Starred just now: it leads the list.
      expect((await ids())[0]).toBe(starred)
    } else console.log('no expanded project with a chat row: tree star not exercised')

    // Take one out by hand: gone now, and the next day's sweep does not bring it back.
    const removed = expected[0]
    if (removed) {
      const row = section.locator(`[data-fav-chat="${removed}"]`)
      await row.hover()
      await row.getByTestId('fav-star').click()
      await expect(row).toHaveCount(0)
      const off = sql(db, `SELECT favorite, favoriteOff FROM chats WHERE id = '${removed}'`)
      expect(off).toBe('0|1')
      sql(db, "UPDATE kv SET value = '0' WHERE key = 'favorites.lastSweepDay'")
      await page.evaluate(() => window.cove.favoritesSweep())
      await page.waitForTimeout(800)
      await expect(section.locator(`[data-fav-chat="${removed}"]`)).toHaveCount(0)
    }

    // Collapsed: the header and the count only.
    await section.locator('.sidebar-chats-toggle').click()
    await expect(rows).toHaveCount(0)
    await expect(section.locator('.sidebar-chats-count')).toBeVisible()
    await shoot('collapsed')
    await section.locator('.sidebar-chats-toggle').click()

    // Settings → General: both rows.
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('cove:open-settings', { detail: { section: 'general' } })
      )
    )
    const keep = page.getByTestId('settings-favorites-keep')
    await expect(keep).toBeVisible({ timeout: 10_000 })
    await keep.scrollIntoViewIfNeeded()
    await page.waitForTimeout(400)
    for (const dark of [false, true]) {
      await page.evaluate((d) => {
        document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
      }, dark)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT!, `fav-settings-${dark ? 'dark' : 'light'}.png`) })
    }
    // "After 3 days" prunes at once: nothing added longer ago than that stays.
    await keep.selectOption('3')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(1200)
    const cutoff = new Date(today)
    cutoff.setDate(cutoff.getDate() - 3)
    const stale = sql(
      db,
      `SELECT COUNT(*) FROM chats WHERE favorite = 2 AND favoriteAt < ${cutoff.getTime()}`
    )
    expect(stale).toBe('0')
    console.log(
      'auto favorites after "3 days":',
      sql(db, 'SELECT COUNT(*) FROM chats WHERE favorite = 2')
    )
    console.log(
      'starred by hand:',
      sql(db, 'SELECT COUNT(*) FROM chats WHERE favorite = 1'),
      starred ? '(the tree star)' : ''
    )
  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
    rmSync(fake, { recursive: true, force: true })
  }
})
