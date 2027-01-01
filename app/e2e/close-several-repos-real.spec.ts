import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * "Why u always asking me this?" (2027-01-01) on a clone of the real stores (made here; the given copy is
 * not written to). Opt-in: COVE_PERF_DATA=<data_copy folder> SEVERAL_SHOTS=<dir>.
 *
 * The project is pointed at a sandbox of several repositories, and three of its real agents at copies in it:
 *  - #894 its folder holds only links, as the real one did: closes by itself, nothing asked;
 *  - #888 a folder git cannot read: closes with one quiet line, folder and branch stay, and "Delete all
 *    closed" says so;
 *  - #896 an edit nobody saved: stays open.
 * Every other chat's folder is taken out of the clone, and no real agent can start.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SEVERAL_SHOTS
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and SEVERAL_SHOTS')

const STUB = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' }))
process.exit(0)
`
function quietEntry(): string {
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
const REPOS = ['superagent-desktop', 'superagent-ios', 'superagent-relay']

test('real data: finished agents of a project of several repositories close without a question', async () => {
  test.setTimeout(180_000)
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cove-several-')))
  const data = join(root, 'data')
  const proj = join(root, 'superagent')
  const bin = join(root, 'bin')
  const home = join(root, 'home')
  for (const d of [data, proj, bin, home, OUT!]) mkdirSync(d, { recursive: true })
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  for (const b of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(bin, b), STUB)
    chmodSync(join(bin, b), 0o755)
  }
  for (const r of REPOS) {
    mkdirSync(join(proj, r))
    git(join(proj, r), 'init', '-q', '-b', 'main')
    writeFileSync(join(proj, r, 'a.txt'), 'a\n')
    git(join(proj, r), 'add', '-A')
    git(join(proj, r), '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'start')
  }
  const copy = (name: string, own: string[]): string => {
    const c = join(proj, '.worktrees', name)
    mkdirSync(c, { recursive: true })
    for (const r of REPOS)
      if (own.includes(r)) git(join(proj, r), 'worktree', 'add', '-q', '-b', name, join(c, r))
      else symlinkSync(join(proj, r), join(c, r))
    return c
  }
  const edit = (c: string): void => writeFileSync(join(c, 'superagent-desktop', 'a.txt'), 'edited\n')
  const folders = {
    894: copy('links', []),
    896: copy('edits', ['superagent-desktop']),
    888: copy('unread', ['superagent-desktop'])
  }
  edit(folders[896])
  edit(folders[888])
  const admin = join(proj, 'superagent-desktop', '.git', 'worktrees')
  const mine = readFileSync(join(folders[888], 'superagent-desktop', '.git'), 'utf8').trim().split('/').pop()!
  renameSync(join(admin, mine), join(root, 'record-away'))

  const db = join(data, 'cove.db')
  const sql = (q: string): string => execFileSync('sqlite3', [db, q], { encoding: 'utf8' }).trim()
  const ws = sql("SELECT id FROM workspaces WHERE path LIKE '%/HOBBY/superagent' AND conductorChatId IS NOT NULL")
  sql(`UPDATE chats SET cwd = NULL; UPDATE workspaces SET path = '${join(root, 'none')}/' || id WHERE id <> '${ws}'; UPDATE workspaces SET path = '${proj}' WHERE id = '${ws}'; UPDATE kv SET value = 'default' WHERE key = 'space.active'`)
  for (const [t, cwd] of Object.entries(folders))
    sql(`UPDATE chats SET cwd = '${cwd}', conductorClosedAt = NULL, conductorState = 'done', conductorStateWhy = 'agent_status: done',
           conductorStateBy = 'agent', conductorStateNote = NULL, conductorSeenAt = ${Date.now()} WHERE workspaceId = '${ws}' AND ticketNumber = ${t}`)

  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', quietEntry()],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      COVE_E2E_AGY_BIN: join(bin, 'agy'),
      COVE_E2E_WATCH_MS: '4000',
      COVE_E2E_AUTOCLOSE_GRACE: '1',
      COVE_E2E_CLOSE_SANDBOX: '1',
      // The clean-up runs, inside the temp directory only (it is off while it sees COVE_PERF_DATA).
      COVE_E2E_CLEANUP: '1',
      COVE_PERF_DATA: '',
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      for (const k of Object.keys(localStorage)) if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 1000))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
        await page.waitForTimeout(500)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
    }
    const closed = (t: number): boolean =>
      sql(`SELECT conductorClosedAt IS NOT NULL FROM chats WHERE workspaceId = '${ws}' AND ticketNumber = ${t}`) === '1'
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: /superagent/i }).first().locator('.sidebar-conductor-name').click()
    await expect.poll(() => [closed(894), closed(888)], { timeout: 60_000, intervals: [1000] }).toEqual([true, true])
    const line = page.getByText('Its folder could not be read, so the folder and its branch stay as they are.').last()
    await expect(line).toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(3000)
    expect(closed(896)).toBe(false)
    expect(readFileSync(join(folders[888], 'superagent-desktop', 'a.txt'), 'utf8')).toBe('edited\n')
    expect(sql("SELECT count(*) FROM kv WHERE key LIKE 'closeGuard.asked:%' AND value = 'unreadable'")).toBe(
      execFileSync('sqlite3', ['-readonly', join(DATA!, 'cove.db'), "SELECT count(*) FROM kv WHERE key LIKE 'closeGuard.asked:%' AND value = 'unreadable'"], { encoding: 'utf8' }).trim()
    )
    await line.scrollIntoViewIfNeeded()
    await shoot('1-quiet-line')

    const panel = page.locator('[data-testid=conductor-panel]:visible')
    const seg = panel.getByTestId('conductor-filter-closed')
    if (await seg.count()) await seg.click()
    else await panel.getByTestId('conductor-filter-menu').selectOption('closed')
    await panel.getByTestId('delete-all-closed').click()
    await expect(page.getByTestId('bulk-confirm')).toBeVisible()
    await page.getByTestId('bulk-details-toggle').click()
    await expect(page.getByTestId('bulk-delete')).toBeEnabled({ timeout: 30_000 })
    await page.getByTestId('bulk-detail-list').evaluate((el) => {
      const row = [...el.querySelectorAll('li')].find((l) => /could not be read|could not check|888/.test(l.textContent ?? ''))
      row?.scrollIntoView({ block: 'center' })
    })
    await expect(page.getByTestId('bulk-row').filter({ hasText: '888' })).toContainText('could not be read, so it stays on disk')
    await shoot('2-delete-all-closed')
    // Delete for real: the chat goes, the folder nobody could read stays as it was.
    await page.getByTestId('bulk-delete').click()
    await expect
      .poll(() => sql(`SELECT count(*) FROM chats WHERE workspaceId = '${ws}' AND ticketNumber = 888`), { timeout: 30_000, intervals: [1000] })
      .toBe('0')
    expect(readFileSync(join(folders[888], 'superagent-desktop', 'a.txt'), 'utf8')).toBe('edited\n')
    expect(git(join(proj, 'superagent-desktop'), 'branch', '--list', 'unread')).toContain('unread')
  } finally {
    await app.close()
  }
})
