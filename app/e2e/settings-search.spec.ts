import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SETTINGS, settingDef, type SettingId } from '../src/renderer/src/lib/settings-index'

/**
 * The search in Settings finds the settings themselves (lib/settings-index.ts, settings-search.ts) and
 * opens each at its row (lib/setting-landing.ts). The sweep opens EVERY setting from the search, with
 * Superagent Control off and on: each must land on its row or say why it is not there.
 */
let app: ElectronApplication
let page: Page
let data: string
let proj: string
const box = '.settings-search'

/** Not Superagent Control's own small window (#dot), which may open first. */
async function mainWindow(a: ElectronApplication): Promise<Page> {
  const main = (): Page | undefined =>
    a.windows().find((p) => p.url().includes('index.html') && !p.url().includes('#'))
  await expect.poll(() => !!main(), { timeout: 30_000 }).toBe(true)
  return main()!
}

test.beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), 'cove-setsearch-data-'))
  proj = mkdtempSync(join(tmpdir(), 'cove-setsearch-proj-'))
  writeFileSync(join(proj, 'README.md'), '# x\n')
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_DOT: '1',
      NODE_ENV: 'production'
    }
  })
  page = await mainWindow(app)
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900))
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 60_000 })
})
test.afterAll(async () => {
  await app?.close()
  for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
})
test.beforeEach(async () => {
  if (await page.locator('.settings-page').count()) await page.click('.settings-done')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
  await page.waitForSelector('.settings-page')
})

const heading = (): ReturnType<Page['locator']> => page.locator('.settings-section-head h2')

test('typing lists the settings; arrows, Return, Escape and ⌘F work', async () => {
  await page.press('body', 'Meta+f')
  await expect(page.locator(box)).toBeFocused()
  await page.fill(box, 'dictation sounds')
  const first = page.locator('.settings-result').first()
  await expect(first).toContainText('Dictation sounds')
  await expect(first).toContainText('Keyboard · Dictation')
  await expect(first.locator('mark').first()).toHaveText('Dictation')
  await expect(first.locator('svg')).toHaveCount(1)
  await expect(first).toHaveAttribute('aria-selected', 'true')
  // The page is not under the results, and nothing in the results can change a setting.
  await expect(page.locator('.settings-content')).toBeHidden()
  await expect(page.locator('.settings-results').locator('input, select, button')).toHaveCount(0)

  await page.fill(box, 'dictation')
  await page.press(box, 'ArrowDown')
  await expect(page.locator('.settings-result').nth(1)).toHaveAttribute('aria-selected', 'true')
  await page.press(box, 'ArrowUp')
  await page.press(box, 'ArrowUp')
  await expect(page.locator('.settings-result').last()).toHaveAttribute('aria-selected', 'true')

  await page.fill(box, 'dictation sounds')
  await page.press(box, 'Enter')
  await expect(heading()).toHaveText('Keyboard')
  const row = page.locator('[data-setting="keyboard.dictation-sounds"]')
  await expect(row).toHaveAttribute('data-found', '')
  await expect(row).toBeFocused()
  // Return on the row found does not flip its switch.
  const on = await row.locator('input').isChecked()
  await row.press('Enter')
  expect(await row.locator('input').isChecked()).toBe(on)
  await expect(row).not.toHaveAttribute('data-found', '', { timeout: 4000 })

  // Escape clears, then closes.
  await row.press('Meta+f')
  await expect(page.locator(box)).toBeFocused()
  await page.fill(box, 'zzzz')
  await expect(page.locator('.settings-search-none')).toContainText('zzzz')
  await page.press(box, 'Escape')
  await expect(page.locator(box)).toHaveValue('')
  await expect(page.locator('.settings-content')).toBeVisible()
  await page.press(box, 'Escape')
  await expect(page.locator('.settings-page')).toHaveCount(0)
})

test('Return waits for a row that loads late, and says why one is not there', async () => {
  await page.fill(box, 'put idle agents')
  await page.press(box, 'Enter')
  await expect(page.locator('[data-setting="advanced.sleep"]')).toHaveAttribute('data-found', '')
  await page.fill(box, 'tokens processed')
  await page.press(box, 'Enter')
  await expect(page.locator('[data-setting="stats.tokens"]')).toHaveAttribute('data-found', '', {
    timeout: 30_000
  })
  await page.fill(box, 'allow terminals')
  await page.press(box, 'Enter')
  await expect(page.locator('[data-setting="phone.control"] .setting-absent')).toHaveText(
    '“Allow terminals and scripting apps” shows here once this is allowed.'
  )
  // Gone with the next page.
  await page.click('.settings-nav-item[title="Phone"]')
  await expect(page.locator('.setting-absent')).toHaveCount(0)
})

test('a double-click on a result does not press what the page shows there', async () => {
  const kept = (): Promise<string> =>
    page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort()))
  const before = await kept()
  for (const q of ['notifications', 'favorites', 'dictation']) {
    await page.fill(box, q)
    const n = Math.min(await page.locator('.settings-result').count(), 4)
    for (let i = 0; i < n; i++) {
      await page.fill(box, q)
      const hit = page.locator('.settings-result').nth(i)
      const b = (await hit.boundingBox())!
      // At the right edge, where the switches are.
      await hit.dblclick({ position: { x: b.width - 30, y: b.height / 2 } })
      await expect(page.locator('.settings-results')).toHaveCount(0)
    }
  }
  expect(await kept()).toBe(before)
})

test('a narrow window has the search too', async () => {
  await page.setViewportSize({ width: 760, height: 800 })
  await expect(page.locator(box)).toBeVisible()
  const at = (await page.locator(box).boundingBox())!
  const title = (await page.locator('.settings-page-head h1').boundingBox())!
  const done = (await page.locator('.settings-done').boundingBox())!
  expect(at.x).toBeGreaterThan(title.x + title.width)
  expect(at.x + at.width).toBeLessThan(done.x)
  expect(at.width).toBeGreaterThan(120)
  // On one line with the title and Done.
  expect(Math.abs(at.y + at.height / 2 - (done.y + done.height / 2))).toBeLessThan(2)
  await page.fill(box, 'accent')
  await page.press(box, 'Enter')
  await expect(page.locator('[data-setting="look.accent"]')).toHaveAttribute('data-found', '')
  await page.setViewportSize({ width: 1440, height: 900 })
})

type Sweep = { landed: string[]; said: string[]; missing: string[]; wrong: string[] }

async function sweep(): Promise<Sweep> {
  const out: Sweep = { landed: [], said: [], missing: [], wrong: [] }
  for (const id of Object.keys(SETTINGS) as SettingId[]) {
    const d = settingDef(id)
    await page.fill(box, d.title)
    const hit = page.locator(`.settings-result[data-key="${id}"]`)
    if (!(await hit.count())) {
      if (!d.only) out.missing.push(id)
      continue
    }
    await hit.click()
    const got = await page
      .waitForFunction(
        (x) => {
          const c = document.querySelector('.settings-content')!.getBoundingClientRect()
          const el = document.querySelector<HTMLElement>(`[data-setting="${x}"][data-found]`)
          const at = el ?? document.querySelector<HTMLElement>('.setting-absent')
          if (!at) return null
          const r = at.getBoundingClientRect()
          if (r.top < c.top - 1 || r.top > c.bottom - 10) return null
          let group = ''
          for (const l of document.querySelectorAll(
            '.settings-content .settings-group-label, .settings-content .phone-subhead'
          ))
            if (l.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING)
              group = l.textContent ?? ''
          return {
            kind: el ? 'row' : 'note',
            group,
            row: !!el?.classList.contains('settings-row'),
            // A second Return must have nothing to press.
            control: !!document.activeElement?.matches(
              'button, a, input:not(.settings-search), select, textarea'
            ),
            icon: !!el?.querySelector('.setting-icon')
          }
        },
        id,
        { timeout: 20_000 }
      )
      .then((h) => h.jsonValue())
      .catch(() => null)
    if (!got) {
      out.missing.push(id)
      continue
    }
    ;(got.kind === 'row' ? out.landed : out.said).push(id)
    if (got.kind === 'note' && !d.absent) out.wrong.push(`${id}: a note nobody wrote`)
    // (The search box keeps the focus where only a note is shown.)
    if (got.control) out.wrong.push(`${id}: the focus is on a control`)
    if (got.row && !got.icon) out.wrong.push(`${id}: no icon`)
    if (got.row && d.group && got.group !== d.group)
      out.wrong.push(`${id}: stands under "${got.group}", the search says "${d.group}"`)
  }
  return out
}

test('every setting opens at its row, or says why it is not there', async () => {
  test.setTimeout(240_000)
  const r = await sweep()
  console.log(`landed ${r.landed.length}, said why ${r.said.length}: ${r.said.join(', ')}`)
  expect(r.missing).toEqual([])
  expect(r.wrong).toEqual([])
})

test('with Superagent Control on, its rows are landed on', async () => {
  test.setTimeout(240_000)
  const on = await page.evaluate(async () => {
    if (!(await window.cove.dotAvailable?.())) return false
    await window.cove.setDotEnabled(true)
    return (await window.cove.setComputerUse(true)).enabled
  })
  test.skip(!on, 'not offered in this build')
  await page.click('.settings-done')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
  const r = await sweep()
  console.log(`landed ${r.landed.length}, said why ${r.said.length}: ${r.said.join(', ')}`)
  expect(r.missing).toEqual([])
  expect(r.wrong).toEqual([])
  expect(r.said.filter((x) => x.startsWith('control.'))).toEqual([])
  await page.evaluate(() => window.cove.setComputerUse(false))
})
