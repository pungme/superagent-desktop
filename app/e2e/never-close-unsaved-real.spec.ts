import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * "agent should never close something that has unsaved work!" (2026-12-06), on a CLONE of the real
 * stores (this spec writes to it with sqlite3). Opt-in:
 *
 *   COVE_PERF_DATA=<clone> NEVERCLOSE_SHOTS=<dir> [NEVERCLOSE_PROJECT=mff-landingpage]
 *     npx playwright test e2e/never-close-unsaved-real.spec.ts
 *
 * The real reviewer #230 ("Review: Screener prizes promo page", closed by the heartbeat tidy while its
 * folder held the PIN file its test run wrote) and #198 (a reviewer left half way through a merge) are
 * reopened in the copy, each pointed at a sandbox copy in the temp directory shaped like its real
 * folder (the project's path in the copy points there too). The app may only write inside the temp
 * directory (COVE_E2E_CLOSE_SANDBOX). Then the heartbeat runs by itself:
 *  - #230: its PIN file is saved into the project's `.superagent/from-agents/` FIRST, then it closes;
 *  - #198: it cannot tell, so it stays open and Main gets one plain yes/no to relay.
 * Launched through quiet-launch.cjs: no native dialog can reach the screen.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.NEVERCLOSE_SHOTS
const PROJECT = process.env.NEVERCLOSE_PROJECT ?? 'mff-landingpage'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const SETTLED = 230
const STUCK = 198

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
setTimeout(() => process.exit(0), 120_000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA (a clone) and NEVERCLOSE_SHOTS')

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
const commit = (cwd: string, msg: string): void => {
  git(cwd, 'add', '-A')
  git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', msg)
}
const sql = (db: string, q: string): string => execFileSync('sqlite3', [db, q], { encoding: 'utf8' }).trim()

test('real data: an agent with unsaved work is settled first or stays open', async () => {
  test.setTimeout(300_000)
  // A sandbox project shaped like the real one: screener/.pin is ignored, the reviewers' copies sit in
  // its .worktrees.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cove-neverclose-')))
  const proj = join(root, PROJECT)
  mkdirSync(join(proj, 'screener'), { recursive: true })
  git(proj, 'init', '-q', '-b', 'main')
  writeFileSync(join(proj, 'screener', 'server.mjs'), 'serve\n')
  writeFileSync(join(proj, 'screener', '.gitignore'), '.pin\n')
  writeFileSync(join(proj, 'a.txt'), 'a\n')
  writeFileSync(join(proj, '.gitignore'), '.worktrees/\n.superagent/\n')
  commit(proj, 'init')
  writeFileSync(join(proj, 'screener', '.pin'), '1111\n')
  const settledWt = join(proj, '.worktrees', 'wt-mx8vfawa')
  git(proj, 'worktree', 'add', '-q', '-b', 'review-mx8vfawa', settledWt)
  // What #230's test run left: the server's PIN file.
  writeFileSync(join(settledWt, 'screener', '.pin'), '4821\n')
  const stuckWt = join(proj, '.worktrees', 'wt-mx7xulac')
  git(proj, 'worktree', 'add', '-q', '-b', 'review-mx7xulac', stuckWt)
  writeFileSync(join(stuckWt, 'a.txt'), 'theirs\n')
  commit(stuckWt, 'theirs')
  writeFileSync(join(proj, 'a.txt'), 'ours\n')
  commit(proj, 'ours')
  try {
    git(stuckWt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', 'main')
  } catch {
    // left half way, as #198's was
  }

  const db = join(DATA!, 'cove.db')
  const ws = sql(db, `SELECT id FROM workspaces WHERE name = '${PROJECT}'`)
  const idOf = (t: number): string =>
    sql(db, `SELECT id FROM chats WHERE workspaceId = '${ws}' AND conductorParentId IS NOT NULL AND ticketNumber = ${t}`)
  const settledId = idOf(SETTLED)
  const stuckId = idOf(STUCK)
  expect(settledId).not.toBe('')
  expect(stuckId).not.toBe('')
  sql(db, `UPDATE workspaces SET path = '${proj}' WHERE id = '${ws}'`)
  sql(db, `UPDATE chats SET conductorClosedAt = NULL, cwd = '${settledWt}' WHERE id = '${settledId}'`)
  sql(db, `UPDATE chats SET conductorClosedAt = NULL, cwd = '${stuckWt}' WHERE id = '${stuckId}'`)
  // Their authors are closed, so the heartbeat tidy closes the reviewers at once (as it did #230).
  sql(db, `UPDATE chats SET conductorClosedAt = 1796000000000 WHERE id IN (SELECT conductorReviewOf FROM chats WHERE id IN ('${settledId}', '${stuckId}'))`)
  sql(db, `DELETE FROM kv WHERE key LIKE 'closeGuard.asked:%'`)

  const fake = mkdtempSync(join(tmpdir(), 'cove-neverclose-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_WATCH_MS: '6000',
      COVE_E2E_CLOSE_SANDBOX: '1',
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      for (const k of Object.keys(localStorage))
        if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 1000))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })

    const closedOf = (): Promise<Record<number, boolean>> =>
      page.evaluate(
        async ([w, ts]) => {
          const st = (await window.cove.conductorGet(w as string))!
          const out: Record<number, boolean> = {}
          for (const s of st.sessions)
            if ((ts as number[]).includes(s.ticket as number)) out[s.ticket as number] = s.status === 'closed'
          return out
        },
        [ws, [SETTLED, STUCK]] as const
      )
    // The heartbeat tidy (every tick) and the finish sweep run by themselves.
    await expect.poll(async () => (await closedOf())[SETTLED], { timeout: 120_000, intervals: [2000] }).toBe(true)
    const savedCopy = join(proj, '.superagent', 'from-agents', 'wt-mx8vfawa-unsaved', 'screener', '.pin')
    expect(readFileSync(savedCopy, 'utf8')).toBe('4821\n')
    // #198 could not be settled: never closed, its folder untouched, Main asked once.
    await page.waitForTimeout(15_000)
    expect((await closedOf())[STUCK]).toBe(false)
    expect(git(stuckWt, 'status', '--porcelain')).toContain('UU a.txt')
    expect(existsSync(join(proj, '.superagent', 'from-agents', 'wt-mx7xulac-unsaved'))).toBe(false)
    expect(sql(db, `SELECT value FROM kv WHERE key = 'closeGuard.asked:${stuckId}'`)).toBe('conflict')

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1500)
    // Main's chat shows the question's notice in one quiet line.
    await expect(page.getByTestId('system-notice').filter({ hasText: `#${STUCK}` }).last()).toBeVisible({
      timeout: 30_000
    })
    const theme = async (dark: boolean): Promise<void> => {
      await app.evaluate(({ nativeTheme }, d) => {
        nativeTheme.themeSource = d ? 'dark' : 'light'
      }, dark)
      await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
    }
    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(900)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
    }
    await panel.locator('input[type=search], [data-testid=conductor-search] input').first().fill(String(STUCK)).catch(() => undefined)
    await page.waitForTimeout(800)
    await shoot('stays-open-198')
    await panel.locator('input[type=search], [data-testid=conductor-search] input').first().fill(String(SETTLED)).catch(() => undefined)
    await page.waitForTimeout(800)
    await shoot('closed-after-saving-230')
  } finally {
    await app.close()
  }
})
