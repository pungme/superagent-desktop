import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Settings in the quick search (⌘K): typing finds them, picking one opens Settings at its row and
 * marks it. The agents' CLIs are stand-ins and HOME is empty. Opt-in for real data: COVE_PERF_DATA
 * (a data_copy), PALSET_SHOTS=<folder> for pictures and typing times; an older build with
 * COVE_APP_OUT + PALSET_TAG=before only measures.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PALSET_SHOTS
const TAG = process.env.PALSET_TAG ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!/bin/sh
case "$1" in
  --version) echo "2.1.325 (Claude Code)";;
  auth) echo '{"loggedIn":true,"email":"e2e@example.com","subscriptionType":"max"}';;
esac
exit 0
`

let app: ElectronApplication
let page: Page
let tmp: string

/** Not Superagent Control's own small window (#dot), which may open first. */
async function mainWindow(a: ElectronApplication): Promise<Page> {
  const main = (): Page | undefined =>
    a.windows().find((p) => p.url().includes('index.html') && !p.url().includes('#'))
  await expect.poll(() => !!main(), { timeout: 30_000 }).toBe(true)
  return main()!
}

test.beforeAll(async () => {
  test.setTimeout(180_000)
  tmp = mkdtempSync(join(tmpdir(), 'cove-palset-'))
  const data = join(tmp, 'data')
  const home = join(tmp, 'home')
  const proj = join(tmp, 'e2e-project')
  for (const d of [data, join(home, '.claude'), proj]) mkdirSync(d, { recursive: true })
  if (DATA)
    for (const f of ['cove.db', 'transcripts.sqlite'])
      execFileSync('/bin/cp', ['-c', join(DATA, f), join(data, f)])
  writeFileSync(join(tmp, 'agent'), FAKE)
  chmodSync(join(tmp, 'agent'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      ...(DATA ? {} : { COVE_E2E_PROJECT: proj }),
      COVE_E2E_CLAUDE_BIN: join(tmp, 'agent'),
      COVE_E2E_AGY_BIN: join(tmp, 'agent'),
      COVE_E2E_DOT: '1',
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  page = await mainWindow(app)
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await page.reload()
  await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
  await page.setViewportSize({ width: 1440, height: 900 })
})
test.afterAll(async () => {
  await app?.close()
  if (tmp) rmSync(tmp, { recursive: true, force: true })
})

async function openPalette(): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows())
      if (!w.webContents.getURL().includes('#')) w.webContents.send('menu:command-palette')
  })
  await expect(page.locator('.cmdk-input')).toBeFocused()
}
const theme = (t: string): Promise<void> =>
  page.evaluate((x) => {
    document.documentElement.setAttribute('data-theme', x)
    window.cove.setTheme?.(x as 'light')
  }, t)
const shot = async (name: string): Promise<void> => {
  if (!OUT) return
  mkdirSync(OUT, { recursive: true })
  await page.screenshot({ path: join(OUT, `${name}.png`) })
}
const sections = (): Promise<string[]> =>
  page
    .locator('.cmdk-section')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.section ?? ''))
const settingRows = (): ReturnType<Page['locator']> =>
  page.locator('.cmdk-section[data-section="Settings"] .cmdk-item')

/** Pick a result, and see its row marked and holding the focus, not a control. */
async function pick(query: string, title: string, setting: string): Promise<void> {
  await openPalette()
  await page.fill('.cmdk-input', query)
  await settingRows().filter({ hasText: title }).first().click()
  await expect(page.locator('.cmdk-panel')).toHaveCount(0)
  const target = page.locator(`[data-setting="${setting}"]`)
  await expect(target).toHaveAttribute('data-found', '')
  await expect(target).toBeInViewport()
  await expect(target).toBeFocused()
}

test('typing finds settings, above Ask, and picking one lands on it', async () => {
  test.skip(TAG === 'before', 'an older build only measures')
  test.setTimeout(240_000)
  for (const t of ['light', 'dark']) {
    await theme(t)
    await openPalette()
    await page.fill('.cmdk-input', 'analytic')
    await expect(settingRows().first()).toContainText('Statistics')
    await expect(settingRows().filter({ hasText: 'Tokens processed' })).toContainText(
      'Settings › Statistics'
    )
    const order = await sections()
    console.log('analytic', t, order.join(' | '))
    if (order.includes('Ask'))
      expect(order.indexOf('Settings')).toBeLessThan(order.indexOf('Ask'))
    // Return takes the first row, never Ask.
    await expect(page.locator('.cmdk-item.active')).not.toHaveAttribute('data-kind', 'send')
    await shot(`analytic-${t}`)
    await page.fill('.cmdk-input', 'voice')
    await expect(settingRows().first()).toBeVisible()
    console.log('voice', t, (await sections()).join(' | '))
    await shot(`several-${t}`)
    await page.fill('.cmdk-input', 'zzqyxv')
    await expect(settingRows()).toHaveCount(0)
    await shot(`none-${t}`)
    await page.press('.cmdk-input', 'Escape')

    await pick('dark mode', 'Appearance', 'look.appearance')
    await page.waitForTimeout(250)
    await shot(`landed-appearance-${t}`)
    // Settings already open, on another page: the pick still goes there.
    await pick('developer mode', 'Developer mode', 'advanced.developer')
    await page.waitForTimeout(250)
    await shot(`landed-developer-${t}`)
    // The same page again, another setting on it, and back.
    await pick('reset superagent', 'Reset Superagent', 'advanced.reset')
    await pick('developer mode', 'Developer mode', 'advanced.developer')
    await page.click('.settings-done')
    // A protected page opens for the person and stays sealed from agents.
    await pick('saved logins', 'Saved logins', 'logins.saved')
    await expect(page.locator('.settings-content')).toHaveAttribute('data-agent-sealed', '')
    await page.click('.settings-done')
    // A page itself, with Return.
    await openPalette()
    await page.fill('.cmdk-input', 'analytic')
    await page.press('.cmdk-input', 'Enter')
    await expect(page.locator('.settings-section-head h2')).toHaveText('Statistics')
    await expect(page.getByText('Counting…')).toHaveCount(0, { timeout: 60_000 })
    await shot(`landed-statistics-${t}`)
    await page.click('.settings-done')
    // A row on that slow page is waited for.
    await pick('tokens processed', 'Tokens processed', 'stats.tokens')
    await shot(`landed-tokens-${t}`)
    await page.click('.settings-done')
    // Closed, then opened the ordinary way: nothing is picked again.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
    await expect(page.locator('.settings-section-head h2')).toHaveText('General')
    await page.waitForTimeout(300)
    await expect(page.locator('[data-found]')).toHaveCount(0)
    await page.click('.settings-done')
  }
})

// The words the review found: the first row is what Return takes, and must be what it was without
// Settings (run once on a build without them with PALSET_TAG=before, then compare the files).
test('the first row per word', async () => {
  test.skip(!OUT, 'set PALSET_SHOTS')
  const words = (
    'plugin plugins channel channels performance worktree worktrees queued block company shell ' +
    'command make mak logs put url follow mee usage tokens activity analytic'
  ).split(' ')
  const first: Record<string, string> = {}
  await openPalette()
  for (const word of words) {
    await page.fill('.cmdk-input', word)
    first[word] = (await page.locator('.cmdk-item.active').innerText()).replace(/\s+/g, ' ')
  }
  writeFileSync(join(OUT!, `first-${TAG}.json`), JSON.stringify(first, null, 1))
  if (TAG !== 'before') await expect(settingRows().first()).toContainText('Statistics')
  await page.press('.cmdk-input', 'Escape')
})

test('the skill pick leaves nothing for a second Return to press', async () => {
  test.skip(TAG === 'before', 'an older build only measures')
  for (const t of ['light', 'dark']) {
    await theme(t)
    await pick('save last session', 'Save last session', 'skills.save-session')
    expect(
      await page.evaluate(() => document.activeElement?.matches('button, a, input, textarea'))
    ).toBe(false)
    await page.waitForTimeout(250)
    await shot(`fix-skill-${t}`)
    await page.click('.settings-done')
  }
})

test('how long a key takes', async () => {
  test.skip(!OUT, 'set PALSET_SHOTS')
  test.setTimeout(180_000)
  await openPalette()
  const times = await page.evaluate(async () => {
    const input = document.querySelector<HTMLInputElement>('.cmdk-input')!
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    const out: number[] = []
    const words = ['analytic', 'dark mode', 'voice', 'superagent', 'fix the header', 'theme']
    for (let round = 0; round < 8; round++)
      for (const word of words)
        for (let i = 1; i <= word.length; i++) {
          const t0 = performance.now()
          set.call(input, word.slice(0, i))
          input.dispatchEvent(new Event('input', { bubbles: true }))
          await Promise.resolve()
          void document.querySelector<HTMLElement>('.cmdk-list')!.offsetHeight
          // The first round warms up.
          if (round) out.push(performance.now() - t0)
          await new Promise((r) => setTimeout(r, 0))
        }
    return out.sort((a, b) => a - b)
  })
  const at = (p: number): number => Math.round(times[Math.floor(p * (times.length - 1))] * 10) / 10
  const result = { keys: times.length, median: at(0.5), p95: at(0.95), max: at(1) }
  console.log(TAG, JSON.stringify(result))
  mkdirSync(OUT!, { recursive: true })
  writeFileSync(join(OUT!, `typing-${TAG}.json`), JSON.stringify(result))
  await page.press('.cmdk-input', 'Escape')
})
