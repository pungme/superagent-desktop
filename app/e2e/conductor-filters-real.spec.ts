import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The agents list's filter (All · Working · Waiting · Needs you · Done · Closed) on a COPY of the
 * user's real stores (COVE_PERF_DATA = a folder holding copies of cove.db and transcripts.sqlite).
 * Opt-in; FILTER_SHOTS=<folder> saves light and dark, wide and narrow, and the compact column.
 * Read-only for the real data: the app runs on the copy and spawns nothing.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FILTER_SHOTS
const PROJECT = process.env.FILTER_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and FILTER_SHOTS')

const KEYS = ['active', 'working', 'waiting', 'needs', 'done', 'closed'] as const
const STATE: Record<string, string[]> = {
  working: ['working'],
  waiting: ['waiting', 'idle'],
  needs: ['needs-you'],
  done: ['done'],
  closed: ['closed']
}

test('real data: filter the agents by state', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-filter-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  const size = (w: number, h = 900): Promise<void> =>
    app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
      [w, h]
    )
  const theme = (page: Page, dark: boolean): Promise<void> =>
    page.evaluate(
      (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
      dark
    )
  const both = async (page: Page, name: string): Promise<void> => {
    for (const dark of [false, true]) {
      await theme(page, dark)
      await page.waitForTimeout(350)
      await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
    }
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      for (const k of Object.keys(localStorage))
        if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    await size(1440)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const openList = async (): Promise<ReturnType<Page['locator']>> => {
      const rows = page.getByTestId('sidebar-conductor-row')
      await expect(rows.first()).toBeVisible({ timeout: 30_000 })
      await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
      const panel = page.locator('[data-testid=conductor-panel]:visible')
      await expect(panel).toHaveCount(1, { timeout: 30_000 })
      await page.waitForTimeout(1200)
      return panel
    }
    const panel = await openList()
    const filters = panel.getByTestId('conductor-filters')

    // Where the segments land at each window width (beside the title, below it, or a menu).
    let shotBelow = false
    for (const w of [1920, 1880, 1840, 1800, 1760, 1720, 1680, 1440, 1200]) {
      await size(w)
      await page.waitForTimeout(500)
      const place = await filters.getAttribute('data-place')
      console.log('PLACE', w, place)
      if (place === 'below' && !shotBelow) {
        shotBelow = true
        await both(page, 'filters-below-title')
      }
    }
    await size(1920)
    await page.waitForTimeout(500)
    // Wide: the segments, All by default.
    await expect(filters).toHaveAttribute('data-mode', 'segments')
    await expect(panel.getByTestId('conductor-filter-active')).toHaveAttribute(
      'aria-checked',
      'true'
    )
    const counts: Record<string, number> = {}
    for (const k of KEYS) {
      const t = (await panel.getByTestId(`conductor-filter-${k}`).textContent()) ?? ''
      counts[k] = Number(t.replace(/\D+/g, '') || 0)
      // A zero count is hidden; the segment stays.
      if (!counts[k]) expect(t).not.toMatch(/\d/)
    }
    console.log('COUNTS', JSON.stringify(counts))
    expect(await panel.getByTestId('conductor-session').count()).toBe(counts.active)
    await both(page, 'filters-all-wide')

    // Each segment shows just its state, and as many cards as its count.
    for (const k of KEYS.slice(1)) {
      await panel.getByTestId(`conductor-filter-${k}`).click()
      await page.waitForTimeout(250)
      const states = await panel
        .locator('[data-testid=conductor-session]')
        .evaluateAll((els) => els.map((e) => e.getAttribute('data-state') ?? ''))
      expect(states.length, k).toBe(counts[k])
      for (const s of states) expect(STATE[k], `${k} shows ${s}`).toContain(s)
      if (!counts[k]) await expect(panel.getByTestId('conductor-empty')).toBeVisible()
    }
    await panel.getByTestId('conductor-filter-waiting').click()
    await both(page, 'filters-waiting-wide')

    // An empty segment: a calm line, not a blank area.
    const empty = KEYS.find((k) => k !== 'active' && !counts[k])
    if (empty) {
      await panel.getByTestId(`conductor-filter-${empty}`).click()
      await expect(panel.getByTestId('conductor-empty')).toBeVisible()
      console.log('EMPTY', empty, await panel.getByTestId('conductor-empty').textContent())
      await both(page, `filters-empty-${empty}-wide`)
    }

    // Keyboard: ←/→ move between segments when the control has focus.
    await panel.getByTestId('conductor-filter-working').click()
    await page.keyboard.press('ArrowRight')
    await expect(panel.getByTestId('conductor-filter-waiting')).toHaveAttribute(
      'aria-checked',
      'true'
    )
    await expect(panel.getByTestId('conductor-filter-waiting')).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await expect(panel.getByTestId('conductor-filter-active')).toHaveAttribute(
      'aria-checked',
      'true'
    )
    await page.keyboard.press('ArrowLeft')
    await expect(panel.getByTestId('conductor-filter-active')).toHaveAttribute(
      'aria-checked',
      'true'
    )

    // The search narrows the chosen segment.
    await panel.getByTestId('conductor-filter-waiting').click()
    const search = panel.locator('.cd-search')
    if (await search.count()) {
      const first = await panel
        .locator('[data-testid=conductor-session] .cr-title')
        .first()
        .textContent()
      const word = (first ?? '').split(/\s+/).find((w) => w.length > 4) ?? ''
      await search.fill(word)
      await page.waitForTimeout(250)
      const states = await panel
        .locator('[data-testid=conductor-session]')
        .evaluateAll((els) => els.map((e) => e.getAttribute('data-state') ?? ''))
      for (const s of states) expect(STATE.waiting).toContain(s)
      console.log('SEARCH', word, states.length)
      await search.fill('')
    }

    // Remembered per project: a reload comes back to Waiting.
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const again = await openList()
    await expect(again.getByTestId('conductor-filter-waiting')).toHaveAttribute(
      'aria-checked',
      'true'
    )

    // Narrow: the segments do not fit, a compact dropdown instead.
    for (const w of [1100, 960]) {
      await size(w)
      await page.waitForTimeout(600)
      const mode = await again.getByTestId('conductor-filters').getAttribute('data-mode')
      console.log('WIDTH', w, mode)
      await both(page, `filters-${w}`)
    }
    await size(960)
    await page.waitForTimeout(400)
    await expect(again.getByTestId('conductor-filters')).toHaveAttribute('data-mode', 'menu')
    await again.getByTestId('conductor-filter-menu').selectOption('active')
    await expect(again.getByTestId('conductor-session')).toHaveCount(counts.active)
    await again.getByTestId('conductor-filter-menu').selectOption('waiting')
    await expect(again.getByTestId('conductor-session')).toHaveCount(counts.waiting)
    // The header never spills past the list's right edge.
    const spill = await again.evaluate((el) => {
      const head = el.querySelector('.cd-listhead')!.getBoundingClientRect()
      const f = el.querySelector('[data-testid=conductor-filters]')!.getBoundingClientRect()
      return f.right - head.right
    })
    expect(spill).toBeLessThanOrEqual(1)

    // The compact column beside the browser: the dropdown, same pick.
    await size(1440)
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    const compact = page.getByTestId('conductor-compact')
    await expect(compact).toBeVisible({ timeout: 15_000 })
    await expect(compact.getByTestId('conductor-filters')).toHaveAttribute('data-mode', 'menu')
    await expect(compact.getByTestId('conductor-session')).toHaveCount(counts.waiting)
    await both(page, 'filters-compact-browser')
    await compact.getByTestId('conductor-filter-menu').selectOption('active')
    await expect(compact.getByTestId('conductor-session')).toHaveCount(counts.active)
  } finally {
    await app.close()
  }
})
