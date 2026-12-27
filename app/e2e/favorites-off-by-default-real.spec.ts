import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 2026-12-21, "i swear i never use fav but somehow fav is showing up": the daily sweep added
 * every chat the person wrote in (favorite = 2) because adding by itself was on by default.
 * On a COPY of the real stores (COVE_PERF_DATA, cloned again here) with the setting never
 * touched: after the sweep no added favorite is left, starred ones (favorite = 1) stay, the
 * Favorites section shows only stars (gone when there are none), and Settings shows the
 * switch off. FAV_OFF_SHOTS=<folder> saves the sidebar and Settings, light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FAV_OFF_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

function quietEntry(): string {
  const to = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

const sql = (db: string, q: string): string =>
  execFileSync('sqlite3', [db, q], { encoding: 'utf8' }).trim()

test('real data: nothing is a favorite unless starred', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-favoff-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const db = join(data, 'cove.db')
  // As the person has it: the switch never touched.
  sql(db, "DELETE FROM kv WHERE key = 'cove.favoritesAuto'")
  const added = sql(db, 'SELECT id FROM chats WHERE favorite = 2').split('\n').filter(Boolean)
  const starred = sql(db, 'SELECT id FROM chats WHERE favorite = 1 AND pinned = 0 ORDER BY id')
    .split('\n')
    .filter(Boolean)
  const offBefore = sql(db, 'SELECT COUNT(*) FROM chats WHERE favoriteOff = 1')
  console.log(`copy: ${added.length} added by the sweep, ${starred.length} starred`)

  const fake = mkdtempSync(join(tmpdir(), 'cove-favoff-fake-'))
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
      localStorage.removeItem('cove.favoritesAuto')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    // What the launch sweep (20 s in) does, now.
    await page.evaluate(() => window.cove.favoritesSweep())
    await page.waitForTimeout(2000)

    expect(sql(db, 'SELECT COUNT(*) FROM chats WHERE favorite = 2')).toBe('0')
    expect(
      sql(db, 'SELECT id FROM chats WHERE favorite = 1 AND pinned = 0 ORDER BY id')
        .split('\n')
        .filter(Boolean)
    ).toEqual(starred)
    expect(sql(db, 'SELECT COUNT(*) FROM chats WHERE favoriteOff = 1')).toBe(offBefore)

    const section = page.getByTestId('sidebar-favorites')
    if (starred.length === 0) await expect(section).toHaveCount(0)
    else await expect(section.locator('[data-fav-chat]')).toHaveCount(Math.min(starred.length, 8))
    for (const id of added)
      await expect(page.locator(`[data-testid="sidebar-favorites"] [data-fav-chat="${id}"]`)).toHaveCount(0)

    // A second sweep the next "day" still adds nothing.
    await page.evaluate(() => window.cove.favoritesSweep())
    expect(sql(db, 'SELECT COUNT(*) FROM chats WHERE favorite = 2')).toBe('0')

    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await page.evaluate((d) => {
          document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        }, dark)
        // The window is see-through (vibrancy) in a test run: give the sidebar its colour.
        const style = await page.addStyleTag({
          content: `.sidebar{background:${dark ? '#26272e' : '#ececef'}!important}`
        })
        await page.waitForTimeout(500)
        await page.screenshot({ path: join(OUT, `sidebar-${dark ? 'dark' : 'light'}.png`) })
        await style.evaluate((el) => el.remove())
      }
    }
  } finally {
    await app.close()
  }
})
