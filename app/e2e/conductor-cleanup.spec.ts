import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'

/** The cleanup's own surfaces are styled (not Chromium's grey defaults), and the rows too. */
async function expectCleanupStyled(page: Page, where: string): Promise<void> {
  const r = await page.evaluate(() => {
    const cs = (sel: string): CSSStyleDeclaration | null => {
      const el = document.querySelector(sel)
      return el ? getComputedStyle(el) : null
    }
    const card = cs('.cc-card')
    const primary = cs('.cc-card .cc-primary')
    const act = cs('.cr-act')
    return {
      card: card && { radius: card.borderRadius, border: card.borderTopWidth },
      primary: primary && { radius: primary.borderRadius, bg: primary.backgroundColor },
      act: act && { bg: act.backgroundColor, border: act.borderTopWidth }
    }
  })
  if (r.card) expect(r.card.radius, `${where}: .cc-card`).toBe('10px')
  if (r.primary) {
    expect(r.primary.radius, `${where}: .cc-primary`).toBe('999px')
    expect(r.primary.bg, `${where}: .cc-primary`).not.toBe('rgb(239, 239, 239)')
  }
  expect(r.act, `${where}: .cr-act`).not.toBeNull()
  expect(r.act!.bg, `${where}: .cr-act`).not.toBe('rgb(239, 239, 239)')
  expect(r.act!.border, `${where}: .cr-act`).toBe('0px')
}

/**
 * Automatic cleanup of old finished Conductor agents, on seeded throwaway data (a temporary repo and
 * database; nothing real is touched): five agents closed long ago or lately, one of them clean and
 * merged, one with an unmerged commit, one with uncommitted work, one in the project's own folder,
 * one too young. The real scheduled job runs (sooner); it first ASKS, deletes nothing until the
 * person says Clean up now, then removes only the clean one, writes its history line, keeps the
 * rest and says why.
 */
const git = (cwd: string, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8' })
const DAY = 86_400_000

test('old closed agents: asked first, only the safe one goes, the rest are kept and said so', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-clean-data-'))
  const proj = realpathSync(mkdtempSync(join(tmpdir(), 'cove-clean-proj-')))
  git(proj, 'init', '-q', '-b', 'main')
  writeFileSync(join(proj, 'README.md'), '# project\n')
  git(proj, 'add', '.')
  git(proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init')
  const wt = (name: string, opts: { commit?: boolean; dirty?: boolean } = {}): string => {
    const p = join(proj, '.worktrees', name)
    git(proj, 'worktree', 'add', '-q', '-b', name, p)
    if (opts.commit) {
      writeFileSync(join(p, `${name}.txt`), name)
      git(p, 'add', '.')
      git(p, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', name)
    }
    if (opts.dirty) writeFileSync(join(p, 'wip.txt'), 'not committed')
    return p
  }
  const folders = {
    clean: wt('clean-one'),
    unmerged: wt('unmerged-one', { commit: true }),
    dirty: wt('dirty-one', { dirty: true }),
    young: wt('young-one'),
    fast: wt('fast-one')
  }
  const launch = (extra: Record<string, string> = {}): Promise<ElectronApplication> =>
    electron.launch({
      args: [join(__dirname, '..', 'out', 'main', 'index.js')],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_PROJECT: proj,
        COVE_E2E_CLEANUP_MERGE_MS: '1500',
        NODE_ENV: 'production',
        ...extra
      }
    })

  // 1. Make the agents, close them, and leave.
  let app = await launch()
  let page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
  const titles = [
    'WD-231 Clean and merged',
    'WD-232 Has an unmerged commit',
    'WD-233 Has uncommitted work',
    'WD-234 Works in the project folder',
    'WD-235 Closed lately',
    'WD-236 Closed yesterday, clean'
  ]
  const made = await page.evaluate(async (names) => {
    const tree = await window.cove.storeTree()
    const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
    const ids: string[] = []
    for (const n of names) {
      const id = await window.cove.chatCreate(w.id)
      await window.cove.chatUpdate(id, { title: n })
      ids.push(id)
    }
    const st = await window.cove.conductorEnable(w.id, ids)
    for (const id of ids) await window.cove.conductorClose(w.id, id)
    return { ws: w.id, ids, main: st!.chatId }
  }, titles)
  await app.close()

  // 2. Age them in the (throwaway) database: closed 40 days ago, one 5 days ago; give each a folder.
  const sql = (q: string): void => void execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q])
  const old = Date.now() - 40 * DAY
  const cwds = [folders.clean, folders.unmerged, folders.dirty, proj, folders.young, folders.fast]
  const closedAt = [old, old, old, old, Date.now() - 5 * DAY, Date.now() - DAY]
  made.ids.forEach((id, i) =>
    sql(
      `UPDATE chats SET cwd='${cwds[i]}', conductorClosedAt=${closedAt[i]}, ` +
        `conductorSummary='Did the work of agent ${i}.' WHERE id='${id}'`
    )
  )
  // The fast layer (folders) stays off for the first part: this part is the slow layer's.
  sql("INSERT OR REPLACE INTO kv (key, value) VALUES ('conductor.folderCleanup', 'off')")

  // 3. Launch with the job on: it asks first and deletes nothing.
  app = await launch({ COVE_E2E_CLEANUP: '1' })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
  await expect(page.getByTestId('conductor-panel')).toBeVisible({ timeout: 15_000 })
  const first = page.getByTestId('cleanup-first')
  await expect(first).toBeVisible({ timeout: 20_000 })
  await expect(first).toContainText('1 agent has been closed')
  await expect(first).toContainText('Clean up now')
  await expect(first).toContainText('Keep everything')
  await expect(first).toContainText('Change days')
  await expect(first).toContainText('Staying: 2')
  for (const f of Object.values(folders)) expect(existsSync(f)).toBe(true)
  // The folder count moved from its own row into the Mac status popover (and Settings → Agents).
  await expect(page.getByTestId('folders-line')).toHaveCount(0)
  await page.getByTestId('conductor-mac-busy').click()
  await expect(page.getByTestId('mac-status-pop')).toContainText('5 agent folders · Clean up…')
  await page.getByTestId('conductor-mac-busy').click()
  await page.getByTestId('conductor-filter-closed').click()
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await expectCleanupStyled(page, `Conductor view with the cleanup question, ${theme}`)
  }
  if (process.env.SHOT)
    await page.screenshot({ path: join(process.env.SHOT, 'cleanup-first-run.png') })

  // 4. Say yes: only the clean one goes, folder, branch and record.
  await page.getByTestId('cleanup-first-now').click()
  await expect.poll(() => existsSync(folders.clean), { timeout: 20_000 }).toBe(false)
  expect(git(proj, 'branch', '--list', 'clean-one').trim()).toBe('')
  for (const keep of [folders.unmerged, folders.dirty, folders.young, proj])
    expect(existsSync(keep)).toBe(true)
  expect(git(proj, 'branch', '--list', 'unmerged-one').trim()).toContain('unmerged-one')
  // 5. The quiet notice with Review / Discard / Keep, and the card labels.
  await expect(page.locator('.cc-kept-row')).toHaveCount(2)
  const notice = page.getByTestId('cleanup-kept')
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('folder kept: unmerged work')
  await expect(notice.getByRole('button', { name: 'Review' }).first()).toBeVisible()
  await expect(notice.getByRole('button', { name: 'Discard' }).first()).toBeVisible()
  await expect(notice.getByRole('button', { name: 'Keep' }).first()).toBeVisible()
  // The run goes on after the folder is gone (the others are judged too): wait for its line.
  await expect
    .poll(() =>
      page.evaluate((ws) => window.cove.conductorCleanupView(ws).then((v) => v.line), made.ws)
    )
    .toMatch(
      /^Cleaned up 1 agent older than 30 days; kept 1 with unmerged work, 1 with unsaved work$/
    )
  const state = await page.evaluate((ws) => window.cove.conductorGet(ws), made.ws)
  const left = state!.sessions.map((s) => s.title)
  expect(left).not.toContain(titles[0])
  expect(left).toHaveLength(5)
  const byTitle = Object.fromEntries(state!.sessions.map((s) => [s.title, s]))
  expect(byTitle[titles[1]].keptReason).toBe('folder kept: unmerged work')
  expect(byTitle[titles[2]].keptReason).toBe('folder kept: unsaved work')
  // Worked in the project folder: never touched, and not nagged about (it may be the person's own chat).
  expect(byTitle[titles[3]].keptReason).toBeUndefined()
  expect(byTitle[titles[3]].removesInDays).toBeUndefined()
  expect(byTitle[titles[4]].removesInDays).toBe(25)
  expect(byTitle[titles[4]].keptReason).toBeUndefined()

  await expect(page.locator('.cr-when', { hasText: 'removes in 25 days' })).toBeVisible()
  await expect(page.locator('.cr-when', { hasText: 'folder kept: unmerged work' })).toBeVisible()
  await expectCleanupStyled(page, 'Conductor view after the cleanup')

  // 6. Keep the unmerged one for good; discard the dirty one on purpose. The project folder stays.
  await notice
    .locator('.cc-kept-row', { hasText: 'unmerged commit' })
    .getByTestId('cleanup-keep')
    .click()
  await notice
    .locator('.cc-kept-row', { hasText: 'uncommitted work' })
    .getByTestId('cleanup-discard')
    .click()
  await notice.getByTestId('cleanup-discard-confirm').click()
  await expect.poll(() => existsSync(folders.dirty), { timeout: 20_000 }).toBe(false)
  expect(existsSync(folders.unmerged)).toBe(true)
  expect(existsSync(proj)).toBe(true)

  // 7. The manual preview works with auto Off: at 7 days the agent closed 5 days ago is not in it.
  await page.evaluate(() => window.cove.conductorCleanupSetDays(0))
  const preview = await page.evaluate(() => window.cove.conductorCleanupPreview(7))
  expect(preview.map((p) => p.title)).not.toContain('WD-235 Closed lately')

  // 8. The fast layer: the folders dry run, then Right away takes the safe folders of finished
  //    agents (closed yesterday, closed 5 days ago), keeps every agent's record, never the unmerged one.
  const dry = await page.evaluate(() => window.cove.conductorFoldersPreview())
  const dryBy = Object.fromEntries(dry.map((d) => [d.title, d]))
  expect(dryBy[titles[5]].safe).toBe(true)
  // The unmerged one was Kept by the person: no layer touches it, so it is not even listed.
  expect(dryBy[titles[1]]).toBeUndefined()
  for (const f of Object.values(folders).filter((f) => f !== folders.clean && f !== folders.dirty))
    expect(existsSync(f)).toBe(true)
  await page.evaluate(() => window.cove.conductorFoldersSet('now'))
  await expect.poll(() => existsSync(folders.fast), { timeout: 30_000 }).toBe(false)
  await expect.poll(() => existsSync(folders.young), { timeout: 30_000 }).toBe(false)
  expect(existsSync(folders.unmerged)).toBe(true)
  expect(git(proj, 'branch', '--list', 'fast-one').trim()).toBe('')
  const after = await page.evaluate((ws) => window.cove.conductorGet(ws), made.ws)
  const fastOne = after!.sessions.find((s) => s.title === titles[5])!
  expect(fastOne).toBeTruthy()
  expect(fastOne.ticket).not.toBeNull()
  expect(fastOne.summary).toContain('Did the work')
  expect(fastOne.folderGone).toBe(true)
  await expect(page.locator('.cr-when', { hasText: 'folder cleaned up' }).first()).toBeVisible()
  await expect
    .poll(
      () =>
        page.evaluate((ws) => window.cove.conductorCleanupView(ws).then((v) => v.line), made.ws),
      { timeout: 30_000 }
    )
    .toContain('Freed the folders of 2 finished agents')
  if (process.env.SHOT)
    await page.screenshot({ path: join(process.env.SHOT, 'cleanup-folders.png') })

  // 9. Messaging it again cuts a fresh folder from main, and the Conductor says so.
  const fresh = await page.evaluate(
    ([id, p]) => window.cove.chatEnsureBranch(id, p, 'one more thing'),
    [fastOne.chatId, proj]
  )
  expect(fresh).toContain('/.worktrees/')
  expect(existsSync(fresh!)).toBe(true)
  await expect
    .poll(() =>
      page.evaluate((ws) => window.cove.conductorCleanupView(ws).then((v) => v.line), made.ws)
    )
    .toContain('got a fresh folder from current main')
  await app.close()

  // 10. What the Conductor remembers of the one that went.
  const memory = execFileSync(
    '/usr/bin/sqlite3',
    [join(data, 'cove.db'), "SELECT text FROM conductor_memory WHERE kind='history'"],
    { encoding: 'utf8' }
  )
  expect(memory).toContain('Cleaned-up agent: WD-231 Clean and merged')
  expect(memory).toContain('Work: merged')
  rmSync(data, { recursive: true, force: true })
  rmSync(proj, { recursive: true, force: true })
})
