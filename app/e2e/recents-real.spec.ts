import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, copyFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * The sidebar's Recents section on a CLONE of the real stores (COVE_PERF_DATA): no Activity |
 * Projects switch, a short newest-first list under Today / Routines, "Show more", a click opens the
 * chat. Someone who had Activity selected gets the same layout. Shots to RECENTS_SHOTS.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.RECENTS_SHOTS
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and RECENTS_SHOTS')

test('real data: Recents replaces the Activity switch', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-recents-'))
  for (const name of ['cove.db', 'transcripts.sqlite'])
    for (const ext of ['', '-wal', '-shm'])
      if (existsSync(join(DATA!, name + ext)))
        execFileSync('/bin/cp', ['-c', join(DATA!, name + ext), join(data, name + ext)])
  const out = join(__dirname, '..', 'out')
  const quiet = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), quiet)
  mkdirSync(OUT!, { recursive: true })
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', quiet],
    env: { ...process.env, COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarMode', 'activity') // the old saved choice
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect(page.locator('.sidebar-modes')).toHaveCount(0)
    const section = page.locator('[data-testid="sidebar-recents"]')
    await expect(section).toBeVisible({ timeout: 30_000 })
    const rows = section.locator('[data-testid="recent-row"]')
    expect(await rows.count()).toBeLessThanOrEqual(6)
    // Under Routines, above the Projects header.
    const y = async (sel: string): Promise<number> =>
      (await page.locator(sel).first().boundingBox())!.y
    expect(await y('[data-testid="sidebar-routines"]')).toBeLessThan(
      await y('[data-testid="sidebar-recents"]')
    )
    expect(await y('[data-testid="sidebar-recents"]')).toBeLessThan(
      await y('[data-testid="projects-head"]')
    )
    expect(await page.evaluate(() => localStorage.getItem('cove.sidebarMode'))).toBeNull()

    const shot = async (name: string): Promise<void> => {
      // No window vibrancy in a quiet run: give a dark sidebar its backdrop (lost on every reload).
      if (name.startsWith('dark'))
        await page.addStyleTag({ content: '.sidebar { background: #1e1e20 !important; }' })
      await page.screenshot({
        path: join(OUT!, `${name}.png`),
        clip: { x: 0, y: 0, width: 560, height: 900 }
      })
    }
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => localStorage.setItem('cove.theme', t), theme)
      await page.reload()
      await page.waitForSelector('[data-testid="sidebar-recents"]', { timeout: 30_000 })
      // No window vibrancy in a quiet run, so the sidebar has no backdrop: give it the dark one.
      if (theme === 'dark')
        await page.addStyleTag({ content: '.sidebar { background: #1e1e20 !important; }' })
      for (const w of [244, 380]) {
        await page.evaluate(
          (w) => document.documentElement.style.setProperty('--sidebar-width', `${w}px`),
          w
        )
        await shot(`${theme}-${w}`)
      }
    }
    await page.evaluate(() =>
      document.documentElement.style.setProperty('--sidebar-width', '244px')
    )
    const more = section.locator('.recents-more')
    if (await more.count()) {
      await more.click()
      expect(await rows.count()).toBeGreaterThan(6)
      await shot('dark-more')
      await more.click()
    }
    // Fold it: rows go, the count shows, it is remembered across a reload, and it opens again.
    const toggle = section.locator('.sidebar-chats-toggle')
    const total = await rows.count()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(rows.first()).not.toBeVisible()
    await expect(section.locator('.sidebar-chats-count')).toBeVisible()
    await shot('dark-folded')
    await page.reload()
    await page.waitForSelector('[data-testid="sidebar-recents"]', { timeout: 30_000 })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(rows.first()).not.toBeVisible()
    await toggle.click()
    await expect(rows.first()).toBeVisible()
    expect(await rows.count()).toBe(total)
    // A click opens that chat.
    const second = rows.nth(1)
    await second.click()
    await expect(second).toHaveClass(/\bon\b/)
    await shot('dark-clicked')
    await page.evaluate(() => localStorage.setItem('sidebar.recentsCollapsed', '1'))
    await page.reload()
    await page.waitForSelector('[data-testid="sidebar-recents"]')
    for (const w of [244, 380]) {
      await page.evaluate(
        (w) => document.documentElement.style.setProperty('--sidebar-width', `${w}px`),
        w
      )
      await shot(`dark-folded-${w}`)
    }
    await page.evaluate(() => localStorage.setItem('cove.theme', 'light'))
    await page.reload()
    await page.waitForSelector('[data-testid="sidebar-recents"]')
    await shot('light-folded')
  } finally {
    await app.close().catch(() => {})
  }
})
