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

test('old closed agents: asked first, every closed one goes (work saved first), none is kept', async () => {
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
      args: ['--use-mock-keychain', '--password-store=basic', join(__dirname, '..', 'out', 'main', 'index.js')],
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
  // The desk keeps its other agents list (the compact column) mounted but hidden, so there are two
  // panels: exactly one may be on screen, and the question is asked in that one.
  const panel = page.locator('[data-testid=conductor-panel]:visible')
  await expect(panel).toHaveCount(1, { timeout: 15_000 })
  const first = panel.getByTestId('cleanup-first')
  await expect(first).toBeVisible({ timeout: 20_000 })
  await expect(first).toContainText('4 agents have been closed')
  // It lines up with the list's header text, on the cards' left edge, not with the spine.
  const edges = await panel.evaluate((el) => {
    const list = el.querySelector<HTMLElement>('.cd-list.cards')!
    const card = list.querySelector('[data-testid=cleanup-first]')!.getBoundingClientRect()
    const head = list.querySelector('.cd-listhead')!
    const hs = getComputedStyle(head)
    const hr = head.getBoundingClientRect()
    return {
      card: [card.left, card.right],
      head: [hr.left + parseFloat(hs.paddingLeft), hr.right - parseFloat(hs.paddingRight)]
    }
  })
  expect(Math.abs(edges.card[0] - edges.head[0]), 'left edge').toBeLessThanOrEqual(1)
  expect(Math.abs(edges.card[1] - edges.head[1]), 'right edge').toBeLessThanOrEqual(1)
  await expect(first).toContainText('Clean up now')
  await expect(first).toContainText('Keep everything')
  await expect(first).toContainText('Change days')
  for (const f of Object.values(folders)) expect(existsSync(f)).toBe(true)
  // The folder count moved from its own row into the Mac status popover (and Settings → Agents).
  await expect(page.getByTestId('folders-line')).toHaveCount(0)
  await page.getByTestId('conductor-mac-busy').click()
  await expect(page.getByTestId('mac-status-pop')).toContainText('5 agent folders · Clean up…')
  await page.getByTestId('conductor-mac-busy').click()
  // The filters are segments in a wide view and a menu in a narrow one.
  const menu = panel.getByTestId('conductor-filter-menu')
  if (await menu.isVisible()) await menu.selectOption('closed')
  else await panel.getByTestId('conductor-filter-closed').click()
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await expectCleanupStyled(page, `Conductor view with the cleanup question, ${theme}`)
    if (process.env.SHOT)
      await page.screenshot({ path: join(process.env.SHOT, `cleanup-first-${theme}.png`) })
  }
  if (process.env.SHOT)
    await page.screenshot({ path: join(process.env.SHOT, 'cleanup-first-run.png') })

  // 4. Say yes (2026-12-09: nothing in Closed is ever kept): the clean one, the one with an unmerged
  //    commit and the one with uncommitted work all go, folder and record; the last two are saved to a
  //    rescue branch first. The agent that worked in the project folder loses only its record.
  await panel.getByTestId('cleanup-first-now').click()
  await expect.poll(() => existsSync(folders.clean), { timeout: 20_000 }).toBe(false)
  await expect.poll(() => existsSync(folders.unmerged), { timeout: 30_000 }).toBe(false)
  await expect.poll(() => existsSync(folders.dirty), { timeout: 30_000 }).toBe(false)
  expect(git(proj, 'branch', '--list', 'clean-one').trim()).toBe('')
  expect(existsSync(folders.young)).toBe(true)
  expect(existsSync(proj)).toBe(true)
  const rescued = git(proj, 'branch', '--format=%(refname:short)')
    .split('\n')
    .filter((b) => b.startsWith('rescue/'))
  expect(rescued.length).toBeGreaterThanOrEqual(2)
  const savedIn = (file: string): boolean =>
    rescued.some((b) => git(proj, 'ls-tree', '-r', '--name-only', b).includes(file))
  expect(savedIn('wip.txt'), 'uncommitted work saved').toBe(true)
  expect(savedIn('unmerged-one.txt'), 'unmerged commit saved').toBe(true)
  // 5. No "kept" anywhere: no notice, no card word, only countdowns.
  await expect(page.getByTestId('cleanup-kept')).toHaveCount(0)
  await expect
    .poll(() =>
      page.evaluate((ws) => window.cove.conductorGet(ws).then((s) => s!.sessions.length), made.ws)
    )
    .toBeLessThanOrEqual(3)
  const state = await page.evaluate((ws) => window.cove.conductorGet(ws), made.ws)
  const left = state!.sessions.map((s) => s.title)
  expect(left).not.toContain(titles[0])
  expect(left).not.toContain(titles[1])
  expect(left).not.toContain(titles[2])
  for (const sess of state!.sessions) expect(sess.keptReason).toBeUndefined()
  const byTitle = Object.fromEntries(state!.sessions.map((s) => [s.title, s]))
  expect(byTitle[titles[4]].removesInDays).toBe(25)
  await expect(panel.locator('.cr-gone', { hasText: /deletes in 25 days/ })).toBeVisible()
  await expect(page.locator('.cr-gone', { hasText: /kept/ })).toHaveCount(0)
  await expectCleanupStyled(page, 'Conductor view after the cleanup')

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
  for (const f of [folders.young, folders.fast]) expect(existsSync(f)).toBe(true)
  await page.evaluate(() => window.cove.conductorFoldersSet('now'))
  await expect.poll(() => existsSync(folders.fast), { timeout: 30_000 }).toBe(false)
  await expect.poll(() => existsSync(folders.young), { timeout: 30_000 }).toBe(false)
  expect(git(proj, 'branch', '--list', 'fast-one').trim()).toBe('')
  const after = await page.evaluate((ws) => window.cove.conductorGet(ws), made.ws)
  const fastOne = after!.sessions.find((s) => s.title === titles[5])!
  expect(fastOne).toBeTruthy()
  expect(fastOne.ticket).not.toBeNull()
  expect(fastOne.summary).toContain('Did the work')
  expect(fastOne.folderGone).toBe(true)
  await expect(panel.locator('.cr-when', { hasText: 'folder cleaned up' }).first()).toBeVisible()
  // Housekeeping is never said in the Conductor's chat (2026-12-22, "This message is so confusing").
  expect(
    await page.evaluate((ws) => window.cove.conductorCleanupView(ws).then((v) => v.line), made.ws)
  ).toBeNull()
  if (process.env.SHOT)
    await page.screenshot({ path: join(process.env.SHOT, 'cleanup-folders.png') })

  // 9. Messaging it again cuts a fresh folder from main, quietly.
  const fresh = await page.evaluate(
    ([id, p]) => window.cove.chatEnsureBranch(id, p, 'one more thing'),
    [fastOne.chatId, proj]
  )
  expect(fresh).toContain('/.worktrees/')
  expect(existsSync(fresh!)).toBe(true)
  expect(
    await page.evaluate((ws) => window.cove.conductorCleanupView(ws).then((v) => v.line), made.ws)
  ).toBeNull()
  await app.close()

  // 10. What the Conductor remembers of the one that went.
  const memory = execFileSync(
    '/usr/bin/sqlite3',
    [join(data, 'cove.db'), "SELECT text FROM conductor_memory WHERE kind='history'"],
    { encoding: 'utf8' }
  )
  expect(memory).toContain('Cleaned-up agent: WD-231 Clean and merged')
  // Not one cleanup line in any chat.
  const lines = execFileSync(
    '/usr/bin/sqlite3',
    [
      join(data, 'cove.db'),
      'SELECT count(*) FROM chat_events WHERE data LIKE \'%"id":"cleanup-%\''
    ],
    { encoding: 'utf8' }
  )
  expect(lines.trim()).toBe('0')
  expect(memory).toContain('Work: merged')
  rmSync(data, { recursive: true, force: true })
  rmSync(proj, { recursive: true, force: true })
})
