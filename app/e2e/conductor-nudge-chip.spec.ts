import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * "Conductor kept it going (N)" used to float between cards as a loose label. It is now a quiet
 * "nudged N×" chip on the card it belongs to, in the narrow list and in the fleet strip's hover card,
 * with the whole sentence in its tooltip. A wepush-shaped Conductor (17 agents, one waiting on you),
 * light and dark, normal and narrow. SHOT=<folder> saves pictures.
 */
const TITLES = [
  'UI/UX polish pass on every screen of the advertiser portal',
  'WD-255 Invoice export',
  'Creator Discovery',
  'Advance targeting (followers and viewscore)',
  'WD-375 Wallet top-up',
  'analytics',
  'monitoring',
  'WD-404 Downpayment flow',
  'Cosnova requirements',
  'General improvements 4',
  'WD-412 Campaign list crash',
  'WD-418 Payout rounding',
  'Brand safety review',
  'WD-421 Onboarding copy',
  'Release notes',
  'WD-430 Notification settings',
  'Old spike'
]

const sql = (db: string, q: string): void => {
  execFileSync('/usr/bin/sqlite3', [db, q])
}

const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.SHOT) return
  mkdirSync(process.env.SHOT, { recursive: true })
  await page.screenshot({ path: join(process.env.SHOT, `${name}.png`) })
}

test('a nudged agent carries a quiet chip on its own card, not a loose label', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-nudge-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-nudge-proj-'))
  writeFileSync(join(proj, 'README.md'), '# nudge\n')
  // A git project, so every card has its branch chip next to the nudge.
  for (const a of [
    ['init', '-q', '-b', 'main'],
    ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.'],
    ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']
  ])
    execFileSync('git', a, { cwd: proj })
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    const mcp = readFileSync(urlFile, 'utf8')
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
      return { ws: w.id, ids, main: st!.chatId }
    }, TITLES)
    const call = (name: string, args: Record<string, unknown>, chat: string): Promise<string> =>
      fetch(`${mcp}?ws=${made.ws}&chat=${chat}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args }
        })
      }).then((r) => r.text())
    for (let i = 0; i < 8; i++)
      await call(
        'conductor_note_session',
        {
          ticket: 101 + i,
          summary:
            i === 0
              ? 'Polished spacing, empty states and focus rings on 14 of 19 screens; the rest next.'
              : 'Checked the ticket: all acceptance criteria hold.'
        },
        made.main
      )
    for (const id of made.ids.slice(-2))
      await page.evaluate(([w, c]) => window.cove.conductorClose(w, c), [made.ws, id])

    // The keeper's own record (what conductor-keepgoing writes): one nudge 20 minutes ago on the
    // polish pass, three on another, one long ago (no time kept) on a third, one switched off, one
    // that stopped with a note.
    const db = join(data, 'cove.db')
    const now = Date.now()
    sql(
      db,
      `UPDATE chats SET conductorNudges = 1, conductorNudgedAt = ${now - 20 * 60_000} WHERE id = '${made.ids[0]}'`
    )
    sql(
      db,
      `UPDATE chats SET conductorNudges = 3, conductorNudgedAt = ${now - 3 * 60_000} WHERE id = '${made.ids[2]}'`
    )
    sql(db, `UPDATE chats SET conductorNudges = 2 WHERE id = '${made.ids[9]}'`)
    sql(db, `UPDATE chats SET conductorKeepOff = 1 WHERE id = '${made.ids[10]}'`)
    sql(
      db,
      `UPDATE chats SET conductorNudges = 1, conductorNudgedAt = ${now - 40 * 60_000}, conductorKeepNote = 'Needs you: it needs credentials for the mail service' WHERE id = '${made.ids[11]}'`
    )
    // Two of them work in their own copies on their own branches, with a commit not in main, so the
    // nudge chip sits beside a branch chip with files and an unmerged count.
    const git = (cwd: string, ...a: string[]): void => {
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd })
    }
    for (const [i, branch] of [
      [0, 'ui-polish-advertiser-portal'],
      [2, 'creator-discovery']
    ] as const) {
      const wt = join(proj, '.worktrees', branch)
      git(proj, 'worktree', 'add', '-q', '-b', branch, wt)
      writeFileSync(join(wt, `${branch}.ts`), 'export const x = 1\n')
      writeFileSync(join(wt, 'README.md'), `# ${branch}\n`)
      git(wt, 'add', '.')
      git(wt, 'commit', '-qm', branch)
      sql(db, `UPDATE chats SET cwd = '${wt}' WHERE id = '${made.ids[i]}'`)
    }
    // Waiting on you, nudged before.
    void call(
      'permission_prompt',
      { tool_name: 'Bash', input: { command: 'npm run typecheck' } },
      made.ids[2]
    ).catch(() => undefined)

    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-panel')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('conductor-session')).toHaveCount(15, { timeout: 15_000 })

    await expect(page.locator(`.cr[data-chat="${made.ids[0]}"] .cr-chip-t`)).toHaveText(
      'ui-polish-advertiser-portal',
      { timeout: 20_000 }
    )
    // No loose "kept it going" label anywhere.
    await expect(page.getByText(/kept it going/i)).toHaveCount(0)
    // The chip sits on its own card, among the other chips.
    const polish = page.locator(`.cr[data-chat="${made.ids[0]}"]`)
    const chip = polish.locator('.cr-chips [data-testid=conductor-nudged]')
    await expect(chip).toHaveText('nudged 1×')
    await expect(chip).toHaveAttribute(
      'title',
      /^Stopped early, so the Conductor told it to continue \(1×\)\. Last: .+\.$/
    )
    await expect(chip).toHaveAttribute('aria-label', /Stopped early/)
    await expect(
      page.locator(`.cr[data-chat="${made.ids[2]}"] [data-testid=conductor-nudged]`)
    ).toHaveText('nudged 3×')
    // Counted before the time was kept: the sentence without "Last".
    await expect(
      page.locator(`.cr[data-chat="${made.ids[9]}"] [data-testid=conductor-nudged]`)
    ).toHaveAttribute('title', 'Stopped early, so the Conductor told it to continue (2×).')
    await expect(
      page.locator(`.cr[data-chat="${made.ids[10]}"] [data-testid=conductor-nudge-off]`)
    ).toHaveText('nudges off')
    await expect(
      page.locator(`.cr[data-chat="${made.ids[11]}"] [data-testid=conductor-kept]`)
    ).toHaveText('Needs you: it needs credentials for the mail service')
    // Never nudged: no chip.
    await expect(
      page.locator(`.cr[data-chat="${made.ids[4]}"] [data-testid=conductor-nudged]`)
    ).toHaveCount(0)
    // The chip never wraps onto two lines or spills out of its card.
    for (const id of [made.ids[0], made.ids[2]]) {
      const c = page.locator(`.cr[data-chat="${id}"] [data-testid=conductor-nudged]`)
      const box = (await c.boundingBox())!
      const card = (await page.locator(`.cr[data-chat="${id}"]`).boundingBox())!
      expect(box.height).toBeLessThan(22)
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width)
    }

    await page.waitForTimeout(600)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.waitForTimeout(250)
      await shot(page, `nudge-cards-${theme}`)
      await polish.screenshot({
        path: process.env.SHOT
          ? join(process.env.SHOT, `nudge-card-${theme}.png`)
          : join(data, 'x.png')
      })
    }

    // Narrow window.
    await page.setViewportSize({ width: 980, height: 800 })
    await page.waitForTimeout(500)
    await page.locator(`.cr[data-chat="${made.ids[2]}"]`).scrollIntoViewIfNeeded()
    for (const id of [made.ids[0], made.ids[2]]) {
      const c = page.locator(`.cr[data-chat="${id}"] [data-testid=conductor-nudged]`)
      expect((await c.boundingBox())!.height).toBeLessThan(22)
    }
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.waitForTimeout(250)
      await shot(page, `nudge-narrow-${theme}`)
    }
    await page.setViewportSize({ width: 1440, height: 900 })

    // The compact column beside To-dos.
    await page.getByRole('button', { name: 'Todo' }).click()
    await page.waitForTimeout(700)
    await expect(page.locator('.cd-tree.cards.compact')).toBeVisible()
    const mini = page.locator(
      `.cr-compact[data-chat="${made.ids[0]}"] [data-testid=conductor-nudged]`
    )
    await expect(mini).toHaveText('1×')
    await expect(mini).toHaveAttribute('aria-label', /^Stopped early/)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.waitForTimeout(250)
      await shot(page, `nudge-mini-${theme}`)
    }
    await page.getByRole('button', { name: 'Todo' }).click()
    await page.waitForTimeout(500)

    // The fleet strip: open another agent, hover the nudged one.
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    await page.locator(`.cr[data-chat="${made.ids[4]}"] .cr-open`).click()
    await expect(page.getByTestId('conductor-inspector').last()).toBeVisible()
    const fleetChip = page.locator(`[data-testid=fleet-chip][data-chat="${made.ids[0]}"]`)
    await expect(fleetChip).toHaveAttribute(
      'aria-label',
      /Stopped early, so the Conductor told it to continue \(1×\)/
    )
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.mouse.move(5, 5)
      await fleetChip.hover()
      const tip = page.getByTestId('fleet-tip')
      await expect(tip).toBeVisible()
      await expect(tip.getByTestId('conductor-nudged')).toHaveText('nudged 1×')
      await expect(tip).toContainText('stopped early · last')
      await page.waitForTimeout(250)
      await shot(page, `nudge-fleet-hover-${theme}`)
    }
  } finally {
    await app.close()
    for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
  }
})
