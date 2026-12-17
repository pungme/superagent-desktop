import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Settings → Conductor, on a COPY of the person's real stores (COVE_PERF_DATA, cloned per run) and
 * on a fresh user with nothing. CSET_SHOTS=<folder> saves the page tall, light and dark. Real data:
 * every Conductor of the copy, then several rules added through Settings' own path.
 * COVE_APP_OUT points at an older build inside app/ for "before" pictures (CSET_TAG names them).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CSET_SHOTS
const TAG = process.env.CSET_TAG ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!OUT, 'set CSET_SHOTS (and COVE_PERF_DATA for the real-data run)')

async function shoot(page: Page, name: string): Promise<void> {
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
      window.cove.setTheme?.(d ? 'dark' : 'light')
    }, dark)
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(OUT!, `${TAG}-${name}-${dark ? 'dark' : 'light'}.png`) })
  }
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light')
    window.cove.setTheme?.('light')
  })
}

async function open(data: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: { ...process.env, COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setSize(1440, 900)
    w.webContents.setZoomFactor(1)
  })
  await page.reload()
  await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
  await page.waitForTimeout(1500)
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('cove:open-settings', { detail: { section: 'conductor' } })
    )
  )
  await page.waitForTimeout(1500)
  return { page, close: () => app.close() }
}

test('real data: Settings → Conductor with every Conductor and several rules', async () => {
  test.skip(!DATA, 'set COVE_PERF_DATA')
  test.setTimeout(240_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-cset-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  mkdirSync(OUT!, { recursive: true })
  const { page, close } = await open(data)
  try {
    await page.getByTestId('conductor-picker').click()
    const n = await page.locator('.cprj-row').count()
    await page.getByTestId('conductor-picker').click()
    console.log('conductors:', n)
    expect(n).toBeGreaterThanOrEqual(8)
    await shoot(page, 'real')
    // Several rules: global and for three projects, through Settings' own path.
    await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces)
      const add = (scope: string, text: string): Promise<unknown> =>
        window.cove.conductorRuleAction({ action: 'add', scope, text })
      await add('', 'Answer status questions in 3 lines max')
      await add('', 'Release TestFlight together with every beta')
      const texts = [
        ['Show me screenshots before landing UI changes', 'Never use more than 3 agents at once'],
        ['Follow the ticket rules in my CLAUDE.md'],
        ['Always ask before merging', 'Keep replies short']
      ]
      for (let i = 0; i < 3 && i < ws.length; i++) for (const t of texts[i]) await add(ws[i].id, t)
    })
    await page.waitForTimeout(1200)
    await shoot(page, 'real-rules')
    // 12 rules for one project, some long, then expand one, then a narrow window.
    await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const id = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'supercut')!.id
      const long =
        'Push work to the finish line myself: start requested work in the same turn, never park it as "later" without a real reason, and after an agent finishes do the next step right away. Ask-first actions still need my go.'
      for (let i = 1; i <= 11; i++)
        await window.cove.conductorRuleAction({
          action: 'add',
          scope: id,
          text: i % 3 === 0 ? long : `Short rule number ${i}`
        })
    })
    await page.waitForTimeout(800)
    await page.getByTestId('conductor-picker').click()
    await page.locator('.cprj-row', { hasText: 'supercut' }).click()
    await page.waitForTimeout(300)
    await shoot(page, 'real-twelve')
    await page.locator('.crules-text').nth(2).click()
    await shoot(page, 'real-expanded')
    const app = page.context().browser
    void app
    await page.setViewportSize({ width: 760, height: 900 }).catch(() => {})
    await page.waitForTimeout(400)
    await shoot(page, 'real-narrow')
    await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {})
    await page.getByTestId('conductor-picker').click()
    await page.locator('.cprj-row').nth(1).click()
    await page.waitForTimeout(300)
    await shoot(page, 'real-rules-second')
    await page.getByTestId('conductor-picker').click()
    await page.locator('.cprj-row').nth(0).click()
    await page.waitForTimeout(300)
    // The ⋯ menu names what it removes, and the sheet still confirms.
    await page.getByTestId('conductor-projects-more').first().click()
    await expect(page.getByTestId('conductor-projects-remove')).toContainText(
      'Remove Conductor from'
    )
    await shoot(page, 'real-menu')
    await page.getByTestId('conductor-projects-remove').click()
    await expect(page.locator('#rc-title')).toContainText('Remove the Conductor from')
    await page.waitForTimeout(400)
    await shoot(page, 'real-sheet')
    await page.keyboard.press('Escape')
  } finally {
    await close()
    rmSync(data, { recursive: true, force: true })
  }
})

test('fresh user: Settings → Conductor with nothing yet', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-cset-fresh-'))
  mkdirSync(OUT!, { recursive: true })
  const { page, close } = await open(data)
  try {
    await shoot(page, 'fresh')
  } finally {
    await close()
    rmSync(data, { recursive: true, force: true })
  }
})
