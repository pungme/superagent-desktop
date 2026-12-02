import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * One agent's Delete from its card, on a CLONE of the person's real stores (COVE_PERF_DATA = a
 * folder with cove.db and transcripts.sqlite; cloned per run with `cp -c`). DELONE_SHOTS=<folder>
 * saves the pictures, DELONE_PROJECT picks the project (default wepush). Opt-in.
 *
 * Runs with COVE_E2E_BULK_READ so the plan reads the agents' real folders (git read-only); removing
 * a folder and merging stay refused in a test instance, so nothing of the person's is touched.
 *
 * Checks: the trash on the hover toolbar (full list and compact column), off with its tooltip on a
 * running agent, Delete Agent… in the right-click menu, an agent with nothing to lose hidden at once
 * with an Undo toast (no dialog), Undo bringing it back, the window running out, and an agent with
 * commits not on main getting the merge / keep branch / discard sheet.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.DELONE_SHOTS
const PROJECT = process.env.DELONE_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-del', model: 'claude-opus-5-5', tools: [] })
let n = 0
process.stdin.on('data', () => {})
setInterval(() => {
  n++
  out({ type: 'assistant', message: { id: 'm' + n, role: 'assistant', model: 'claude-opus-5-5', content: [
    { type: 'text', text: 'Working on step ' + n + '.' }
  ] } })
}, 900)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and DELONE_SHOTS')

/* eslint-disable @typescript-eslint/no-explicit-any */
test('real data: delete one agent from its card', async () => {
  test.setTimeout(420_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-delone-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-delone-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const outMain = join(__dirname, '..', 'out', 'main')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), join(outMain, 'quiet.cjs'))
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(outMain, 'quiet.cjs')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_BULK_READ: '1',
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  const theme = (page: Page, t: 'light' | 'dark'): Promise<void> =>
    page.evaluate((d) => document.documentElement.setAttribute('data-theme', d), t)
  const both = async (page: Page, name: string, before?: () => Promise<void>): Promise<void> => {
    for (const t of ['light', 'dark'] as const) {
      await theme(page, t)
      if (before) await before()
      await page.waitForTimeout(700)
      await page.screenshot({ path: join(OUT!, `${name}-${t}.png`) })
    }
    await theme(page, 'light')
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
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    const cards = panel.locator('[data-testid=conductor-session]')
    await expect(cards.first()).toBeVisible({ timeout: 60_000 })

    // The project's agents as main has them.
    const sessions: any[] = await page.evaluate(async (proj) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g: any) => g.workspaces).find((x: any) => x.name === proj)
      ;(window as any).__ws = w.id
      const st = await window.cove.conductorGet(w.id)
      return st.sessions
    }, PROJECT)
    const open = sessions.filter((s) => s.status !== 'closed')
    console.log('AGENTS', sessions.length, 'OPEN', open.length)
    console.log(
      'STATES',
      JSON.stringify(
        open.map((x) => [x.ticket, x.state, x.stateWhy, x.sleeping, (x.running ?? []).length])
      )
    )
    expect(sessions.length).toBeGreaterThanOrEqual(17)

    // One agent runs: its trash is off, with the reason as its tooltip.
    const runner = open.find((s) => s.state !== 'needs-you' && !s.ask)
    const ok = await page.evaluate(
      async (id) => (await window.cove.conductorSend(id, 'Carry on, please.')).ok,
      runner.chatId
    )
    expect(ok).toBe(true)
    const runCard = panel.locator(`[data-chat="${runner.chatId}"]`)
    await expect(runCard).toHaveClass(/hero/, { timeout: 60_000 })
    await page.waitForTimeout(1500)
    console.log('CARDS', await cards.count())

    const hoverTrash = async (card: Locator): Promise<Locator> => {
      await card.scrollIntoViewIfNeeded()
      const b = (await card.boundingBox())!
      await page.mouse.move(b.x + b.width / 2, b.y + 14, { steps: 6 })
      await page.waitForTimeout(350)
      const trash = card.getByTestId('conductor-delete')
      await expect(trash).toBeVisible()
      const t = (await trash.boundingBox())!
      await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 4 })
      await page.waitForTimeout(700)
      return trash
    }

    const runTrash = await hoverTrash(runCard)
    await expect(runTrash).toHaveAttribute('aria-disabled', 'true')
    await expect(runTrash).toHaveAttribute('data-tip', /stop it first/)
    await both(page, '1-running-disabled', async () => {
      await hoverTrash(runCard)
    })
    await runTrash.click({ force: true })
    await expect(page.getByTestId('bulk-toast')).toHaveCount(0)
    await expect(page.getByTestId('delete-choose')).toHaveCount(0)

    // A finished agent: the trash on its hover toolbar, beside the moon and check.
    const done = open.filter((s) => s.state === 'done' && s.chatId !== runner.chatId)
    const doneCard = panel.locator(`[data-chat="${(done[0] ?? open[1]).chatId}"]`)
    await both(page, '2-hover-trash', async () => {
      await hoverTrash(doneCard)
    })

    // Right-click: Delete Agent… under the group items.
    await page.mouse.move(5, 450)
    await doneCard.locator('.cr-open').first().click({ button: 'right' })
    const menu = page.getByTestId('agent-group-menu')
    await expect(menu.getByTestId('agent-group-delete-agent')).toBeVisible()
    await both(page, '3-right-click')
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    // …and off on the running one.
    await runCard.locator('.cr-open').first().click({ button: 'right' })
    await expect(menu.getByTestId('agent-group-delete-agent')).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await page.keyboard.press('Escape')

    // Every open agent's Delete, to see which surface each gets: an agent with nothing to lose is
    // hidden at once with the Undo toast (no dialog), commits not on main get the choice sheet,
    // anything else the confirmation card that lists it. Undo / Cancel each time.
    const toastL = page.getByTestId('bulk-toast')
    const sheetL = page.getByTestId('delete-choose')
    const cardL = page.getByTestId('bulk-confirm')
    let instant: any = null
    let unmergedOne: any = null
    const seen: Record<string, string> = {}
    for (const s of open.filter((x) => x.chatId !== runner.chatId)) {
      if (instant && unmergedOne) break
      const card = panel.locator(`[data-chat="${s.chatId}"]`)
      if (!(await card.count())) continue
      await page.waitForTimeout(4600) // the last toast has gone
      const tr = await hoverTrash(card)
      if ((await tr.getAttribute('aria-disabled')) === 'true') {
        seen[s.ticket] = 'running (off)'
        continue
      }
      await tr.click()
      await expect(toastL.or(sheetL).or(cardL)).toBeVisible({ timeout: 20_000 })
      if (await sheetL.isVisible()) {
        seen[s.ticket] = 'choose'
        unmergedOne ??= s
        await page.getByTestId('delete-choose-cancel').click()
      } else if (await cardL.isVisible()) {
        seen[s.ticket] =
          'card: ' +
          (await cardL.locator('[data-testid=bulk-row]').first().getAttribute('data-outcome'))
        await page.getByTestId('bulk-cancel').click()
      } else {
        const said = await toastL.innerText()
        if (!/Deleting/.test(said)) {
          seen[s.ticket] = 'note: ' + said
          continue
        }
        seen[s.ticket] = 'instant'
        instant ??= s
        await page.getByTestId('bulk-undo').click()
        await expect(toastL).toContainText('Nothing was deleted')
      }
    }
    console.log('SURFACES', JSON.stringify(seen))
    expect(instant, 'an agent with nothing to lose').not.toBeNull()
    await page.waitForTimeout(4600)
    await (await hoverTrash(panel.locator(`[data-chat="${instant.chatId}"]`))).click()
    console.log('INSTANT', instant.ticket, instant.title)
    const toast = toastL
    await expect(toast).toContainText('Deleting')
    await expect(page.getByTestId('bulk-confirm')).toHaveCount(0)
    await expect(panel.locator(`[data-chat="${instant.chatId}"]`)).toHaveCount(0)
    for (const t of ['light', 'dark'] as const) {
      await theme(page, t)
      await page.waitForTimeout(250)
      await page.screenshot({ path: join(OUT!, `4-undo-toast-${t}.png`) })
    }
    await theme(page, 'light')
    await page.getByTestId('bulk-undo').click()
    await expect(toast).toContainText('Nothing was deleted')
    await expect(panel.locator(`[data-chat="${instant.chatId}"]`)).toHaveCount(1)
    await page.screenshot({ path: join(OUT!, '5-undone-light.png') })

    // Again, and the window runs out: deleted (or kept with a reason when its folder cannot go
    // in a test run, where removing folders is refused).
    await page.waitForTimeout(4500)
    await (await hoverTrash(panel.locator(`[data-chat="${instant.chatId}"]`))).click()
    await expect(toast).toContainText('Deleting')
    await expect(toast).toContainText(/Deleted|Kept/, { timeout: 20_000 })
    const after = await toast.innerText()
    console.log('AFTER', after)
    await page.screenshot({ path: join(OUT!, '6-after-window-light.png') })
    if (/Deleted/.test(after))
      await expect(panel.locator(`[data-chat="${instant.chatId}"]`)).toHaveCount(0)

    // Commits not on main: the merge / keep branch / discard sheet, nothing deleted on Cancel.
    if (unmergedOne) {
      const u = unmergedOne
      await page.waitForTimeout(4500)
      await (await hoverTrash(panel.locator(`[data-chat="${u.chatId}"]`))).click()
      const sheet = page.getByTestId('delete-choose')
      await expect(sheet).toBeVisible({ timeout: 20_000 })
      await expect(sheet.getByTestId('delete-choose-merge')).toBeFocused()
      await both(page, '7-unmerged-choice')
      // Merge is refused in a test run: the sheet says so and stays, nothing deleted.
      await sheet.getByTestId('delete-choose-merge').click()
      await expect(page.getByTestId('delete-choose-why')).toContainText('Nothing was merged')
      await expect(sheet.getByTestId('delete-choose-merge')).toBeDisabled()
      await page.screenshot({ path: join(OUT!, '8-merge-refused-light.png') })
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
      await expect(panel.locator(`[data-chat="${u.chatId}"]`)).toHaveCount(1)
      // Keep branch: only the chat goes, with the same Undo; undone here.
      await (await hoverTrash(panel.locator(`[data-chat="${u.chatId}"]`))).click()
      await expect(sheet).toBeVisible({ timeout: 20_000 })
      await sheet.getByTestId('delete-choose-keep').click()
      await expect(sheet).toHaveCount(0)
      await expect(toast).toContainText('Deleting')
      await expect(panel.locator(`[data-chat="${u.chatId}"]`)).toHaveCount(0)
      await page.getByTestId('bulk-undo').click()
      await expect(panel.locator(`[data-chat="${u.chatId}"]`)).toHaveCount(1)
    }

    // The compact column (To-dos take the desk): the same trash on the hover toolbar.
    await page.waitForTimeout(4500)
    await page.getByRole('button', { name: 'Todo', exact: true }).first().click()
    const compact = page.getByTestId('conductor-compact')
    await expect(compact).toBeVisible({ timeout: 15_000 })
    const cCard = compact.locator(`[data-chat="${(done[0] ?? open[1]).chatId}"]`)
    await both(page, '9-compact-hover-trash', async () => {
      await hoverTrash(cCard)
    })
    await expect(cCard.getByTestId('conductor-delete')).toBeVisible()
  } finally {
    await app.close()
  }
})
