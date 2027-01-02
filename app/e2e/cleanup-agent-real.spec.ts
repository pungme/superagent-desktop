import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Real data: the clean-up agent's cards in the chat, its setting, and the list of the biggest things left with its
 * Delete. Conversations come from COVE_PERF_DATA (cloned per run); everything measured and deleted is in a made-up
 * home in the temp folder (COVE_E2E_CLEAN_HOME), and the agents' CLIs are stand-ins, so nothing real is touched.
 * CLEANUP_SHOTS=<folder> keeps light and dark pictures.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CLEANUP_SHOTS
test.skip(!DATA, 'set COVE_PERF_DATA')

const HOUR = 3_600_000
function fixture(): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'clean-home-')))
  const seed = join(home, 'seed')
  execFileSync('/usr/sbin/mkfile', ['256m', seed])
  const cache = (gb: number, hours: number, ...rel: string[]): void => {
    const dir = join(home, ...rel)
    mkdirSync(dir, { recursive: true })
    // Clones: each counts in full for du and takes no room.
    for (let i = 0; i < gb * 4; i++) execFileSync('/bin/cp', ['-c', seed, join(dir, `part-${i}`)])
    const at = (Date.now() - hours * HOUR) / 1000
    for (let i = 0; i < gb * 4; i++) utimesSync(join(dir, `part-${i}`), at, at)
    utimesSync(dir, at, at)
  }
  cache(12, 50, 'Library', 'Caches', 'Supercut', 'motion')
  cache(3, 400, 'Library', 'Caches', 'ms-playwright')
  cache(2, 0, 'Library', 'Caches', 'Figma')
  cache(6, 80, '.npm', '_cacache')
  return home
}

/** A made-up question with a simulator on it: real devices are never looked at in a test run. */
const SIM_CARD = {
  type: 'question',
  items: [
    { id: 'sim:33333333-3333-4333-8333-333333333333', kind: 'simulator', title: 'Switch off and clear the iPhone 17 simulator', what: 'Its wallpaper previews and logs go and iOS makes them again; it restarts the next time an agent needs it.', detail: 'switched on, no agent uses it; 35.1 GB in all. Wallpaper previews and logs go, its apps and their data stay', bytes: 17e9 },
    { id: 'cache:x', kind: 'cache', title: 'Playwright browsers', what: 'Browsers for tests; Playwright downloads them again.', detail: 'a cache of Playwright browsers, last changed 16 days ago', bytes: 3e9 }
  ]
}

test('real data: the cards, the setting and the list', async () => {
  test.setTimeout(240_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-cleanup-real-'))
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('sqlite3', [join(data, 'cove.db'), "DELETE FROM kv WHERE key LIKE 'cleanup.%' OR key = 'disk.biggest'"])
  const home = fixture()
  const fake = mkdtempSync(join(tmpdir(), 'fake-cli-'))
  for (const n of ['claude', 'codex', 'agy']) {
    writeFileSync(join(fake, n), '#!/bin/bash\n[ "$1" = "--version" ] && echo "9.9.9 (Claude Code)" && exit 0\nexit 1\n')
    chmodSync(join(fake, n), 0o755)
  }
  if (OUT) mkdirSync(OUT, { recursive: true })
  const entry = join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: data, NODE_ENV: 'production', HOME: fake,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), COVE_E2E_CODEX_BIN: join(fake, 'codex'), COVE_E2E_AGY_BIN: join(fake, 'agy'),
      COVE_E2E_CLEANUP: '1', COVE_E2E_CLEAN_HOME: home
    }
  })
  app.process().stderr?.on('data', (d) => /leanup|Unhandled|Error/.test(String(d)) && console.log(String(d).slice(0, 600)))
  const shots = async (page: Page, name: string): Promise<void> => {
    for (const mode of ['light', 'dark']) {
      await page.evaluate((m) => document.documentElement.setAttribute('data-theme', m), mode)
      await page.waitForTimeout(250)
      if (OUT) await page.screenshot({ path: join(OUT, `${name}-${mode}.png`) })
    }
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.whatsNewSeen', '["*"]')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    // Folded by the app when the Conductor view needs the room, so there, but not always to be seen.
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    const later = page.getByRole('button', { name: 'Got it' })
    if (await later.isVisible({ timeout: 4000 }).catch(() => false)) await later.click()

    const openAdvanced = (): Promise<unknown> =>
      page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: 'advanced' } })))
    const card = page.getByTestId('cleanup-card')
    // No control on it can be used by an agent working this window (lib/agent-guard.ts): it is the person's yes.
    const fenced = async (): Promise<void> => {
      const r = await page.evaluate(() => {
        const g = (window as unknown as { __agentGuard: () => { pending: boolean; regions: { x: number; y: number; w: number; h: number }[] } }).__agentGuard()
        const controls = [...document.querySelectorAll('[data-testid="cleanup-card"] :is(button, input)')]
        const open = controls.filter((el) => {
          const b = el.getBoundingClientRect()
          return !g.regions.some((q) => b.left >= q.x && b.right <= q.x + q.w && b.top >= q.y && b.bottom <= q.y + q.h)
        })
        return { pending: g.pending, controls: controls.length, open: open.map((el) => el.textContent) }
      })
      expect(r).toMatchObject({ pending: true, open: [] })
      expect(r.controls).toBeGreaterThan(1)
    }
    await expect(card).toBeVisible({ timeout: 60_000 })
    await expect(card).toHaveCount(1)
    await expect(card).toContainText('Should an agent clean up from time to time?')
    await expect(card).toContainText('It could free about 6.0 GB by itself, and up to 17.0 GB more')
    await fenced()
    await shots(page, 'choose')

    await card.getByRole('button', { name: 'Ask me first' }).click()
    await expect(card).toContainText('Clean up now?')
    await fenced()
    await shots(page, 'ask')
    expect(existsSync(join(home, '.npm/_cacache/part-0'))).toBe(true)

    // A question that just took the place of another takes no answer for a moment (lib/press-pause.ts).
    await page.waitForTimeout(800)
    await card.getByRole('button', { name: 'Start' }).click()
    await expect(card).toContainText('Can any of these go?', { timeout: 30_000 })
    expect(existsSync(join(home, '.npm/_cacache/part-0'))).toBe(false) // rebuildable and old: gone
    expect(existsSync(join(home, 'Library/Caches/Supercut/motion/part-0'))).toBe(true) // the person's to decide
    await expect(card.getByRole('button', { name: 'Delete selected' })).toBeDisabled()
    await card.getByRole('checkbox').first().check()
    await expect(card.getByRole('button', { name: 'Delete 1 selected · 12.0 GB' })).toBeEnabled()
    await fenced()
    await shots(page, 'question')
    await card.getByRole('button', { name: /^Delete 1/ }).click()
    await expect(card).toHaveCount(0)
    await expect.poll(() => existsSync(join(home, 'Library/Caches/Supercut/motion/part-0'))).toBe(false)
    expect(existsSync(join(home, 'Library/Caches/ms-playwright/part-0'))).toBe(true)

    await openAdvanced()
    const mode = page.getByLabel('Clean-up agent', { exact: true })
    await expect(mode).toHaveValue('ask')
    const list = page.getByTestId('disk-biggest')
    await expect(list).toContainText('Playwright browsers')
    await expect(list).not.toContainText('Supercut')
    const t0 = Date.now()
    await list.getByRole('button', { name: /^Delete Figma/ }).click()
    // It looks through every open file and the whole folder first: slow while other agents build.
    await expect(list).toContainText('Something wrote to it in the last ten minutes', { timeout: 60_000 })
    console.log(`the check before a delete took ${Date.now() - t0} ms`)
    await list.scrollIntoViewIfNeeded()
    await shots(page, 'settings')
    await list.getByRole('button', { name: /^Delete Playwright/ }).click()
    await expect(list).toContainText('Deleted Playwright browsers: 3.0 GB freed.', { timeout: 60_000 })
    expect(existsSync(join(home, 'Library/Caches/ms-playwright/part-0'))).toBe(false)
    // The question with a simulator on it.
    await app.evaluate(({ BrowserWindow }, card) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('cleanup:changed', { mode: 'ask', card, running: false })
    }, SIM_CARD)
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(card).toContainText('Switch off and clear the iPhone 17 simulator')
    await card.getByRole('checkbox').first().check()
    await expect(card.getByRole('button', { name: /^Clean up 1 selected/ })).toBeEnabled()
    await fenced()
    await shots(page, 'simulator')
    await openAdvanced()
    await mode.selectOption('off')
    await expect(mode).toHaveValue('off')
  } catch (e) {
    const log = join(data, 'memory.log')
    if (existsSync(log)) console.log(readFileSync(log, 'utf8').split('\n').slice(-12).join('\n'))
    console.log(execFileSync('sqlite3', [join(data, 'cove.db'), "SELECT key, substr(value, 1, 300) FROM kv WHERE key LIKE 'cleanup.%'"], { encoding: 'utf8' }))
    console.log(execFileSync('/bin/ps', ['-axo', 'pid,ppid,etime,args'], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(` ${app.process().pid} `)).map((l) => l.slice(0, 200)).join('\n'))
    throw e
  } finally {
    await app.close()
  }
})