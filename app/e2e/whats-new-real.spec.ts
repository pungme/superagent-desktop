import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, copyFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data: the "What's new" card (components/WhatsNew.tsx) after an update.
 * COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite, cloned per run (`cp -c`).
 * WHATSNEW_SHOTS=<folder> keeps light and dark pictures at 1440x900 @2x.
 * Checks: shown to an existing user once, Try it says where the Dot is, Got it puts it away for
 * good (gone after a reload), and it never covers the message box.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.WHATSNEW_SHOTS

test.skip(!DATA, 'set COVE_PERF_DATA')

function quietEntry(): string {
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

test('real data: What’s new shows the Dot once, Try it, Got it', async () => {
  test.setTimeout(240_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-whatsnew-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const app = await electron.launch({
    args: [quietEntry()],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    // Someone who was already using the app: set up, never seen the card.
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.removeItem('cove.whatsNewSeen')
    })
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.setSize(1440, 900)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const card = page.getByTestId('whats-new')
    await expect(card).toBeVisible({ timeout: 10_000 })
    await expect(card).toContainText('Menu bar')
    await expect(card).toContainText('Superagent Control: in your menu bar.')
    await page.waitForTimeout(1500) // the picture's box rises

    const noCover = async (): Promise<void> => {
      const overlap = await page.evaluate(() => {
        const c = document.querySelector('[data-testid=whats-new]')!.getBoundingClientRect()
        const boxes = [...document.querySelectorAll('textarea, [contenteditable=true]')].map((b) =>
          b.getBoundingClientRect()
        )
        return boxes
          .filter(
            (r) =>
              r.width > 0 &&
              !(r.right <= c.left || r.left >= c.right || r.bottom <= c.top || r.top >= c.bottom)
          )
          .map((r) => [r.left, r.top, r.width, r.height].map(Math.round).join(','))
      })
      expect(overlap, 'covers a message box').toEqual([])
    }
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    for (const dark of [false, true]) {
      await theme(dark)
      await page.waitForTimeout(300)
      if (OUT) {
        await page.screenshot({ path: join(OUT, `whats-new-${dark ? 'dark' : 'light'}.png`) })
        const b = (await card.boundingBox())!
        await page.screenshot({
          path: join(OUT, `whats-new-${dark ? 'dark' : 'light'}-close.png`),
          clip: { x: 0, y: b.y - 40, width: b.x + b.width + 260, height: 900 - (b.y - 40) }
        })
      }
    }

    await noCover()
    // Try it: turns the Dot on if needed and says where it is.
    await card.getByRole('button', { name: 'Try it' }).click()
    await expect(card).toContainText('top right of your screen')
    if (OUT) await card.screenshot({ path: join(OUT, 'whats-new-tried-dark.png') })

    // Got it: gone, and gone after a restart too.
    await card.getByRole('button', { name: 'Got it' }).click()
    await expect(card).toHaveCount(0)
    expect(
      await page.evaluate(() => JSON.parse(localStorage.getItem('cove.whatsNewSeen') ?? '[]'))
    ).toContain('dot-2026-12')
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.waitForTimeout(4000)
    expect(await card.count()).toBe(0)

    // The sidebar folded away: the card rises above the message box, never over it.
    await page.evaluate(() => {
      localStorage.removeItem('cove.whatsNewSeen')
      localStorage.setItem('cove.sidebarCollapsed', '1')
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await expect(card).toBeVisible({ timeout: 10_000 })
    await page.waitForTimeout(1500)
    await noCover()
    if (OUT) await page.screenshot({ path: join(OUT, 'whats-new-folded-dark.png') })
    await card.getByRole('button', { name: 'Close' }).click()
    await expect(card).toHaveCount(0)
    await page.evaluate(() => localStorage.setItem('cove.sidebarCollapsed', '0'))
  } finally {
    await app.close()
  }
})
