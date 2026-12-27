import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Drag an agent card onto the Conductor's chat (lib/agent-chips.ts), on a COPY of the person's real
 * stores. COVE_PERF_DATA = a data_copy folder (cloned here with cp -c, never written),
 * DRAGREF_SHOTS = where the pictures go, DRAGREF_PROJECT = the project (default: most open agents).
 *
 *  1. Mid-drag from the full list: the message box lights and names the agent; a picture.
 *  2. Dropped on the transcript (not the box): an attachment chip (icon, id, title, state dot, ×)
 *     lands above the box, which stays empty and focused.
 *  3. A second card: two chips; the same card again stays one; × removes one, Backspace at the
 *     start of the box the last.
 *  4. What is sent puts `agent <name> "<title>"` lines first (checked on the draft, never sent).
 *  5. A card dropped on the list itself (not a group header) changes nothing; a click still opens it.
 *  6. The compact column (beside To-dos) drags the same way.
 * Pictures in light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.DRAGREF_SHOTS
const WANT = process.env.DRAGREF_PROJECT

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and DRAGREF_SHOTS')

function quietEntry(): string {
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

type S = {
  chatId: string
  ticket: number | null
  status: string
  title: string
  key?: string | null
}

test('real data: drag agent cards onto the Conductor as chips', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-dragref-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-dragref-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  mkdirSync(OUT!, { recursive: true })
  const app = await electron.launch({
    args: [quietEntry()],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const theme = (page: Page, dark: boolean): Promise<void> =>
    page.evaluate(
      (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
      dark
    )
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })

    const pick = await page.evaluate(async (want) => {
      const tree = await window.cove.storeTree()
      let best: { id: string; name: string; open: number } | null = null
      for (const w of tree.flatMap((g) => g.workspaces)) {
        const st = await window.cove.conductorGet(w.id)
        if (!st) continue
        const open = st.sessions.filter((s) => s.status !== 'closed').length
        if (want ? w.name === want : !best || open > best.open)
          best = { id: w.id, name: w.name, open }
      }
      return best
    }, WANT)
    expect(pick, 'a project with a Conductor').toBeTruthy()
    console.log('PROJECT', pick!.name, 'open agents', pick!.open)
    expect(pick!.open).toBeGreaterThanOrEqual(17)
    const sessions = (await page.evaluate(
      async (w) => (await window.cove.conductorGet(w))!.sessions,
      pick!.id
    )) as S[]

    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: pick!.name })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const main = page.locator('[data-conductor-main]:visible').first()
    const box = main.locator('textarea.easy-input')
    await expect(box).toBeEnabled({ timeout: 30_000 })
    await box.fill('')
    await page.mouse.move(5, 5)
    await page.waitForTimeout(3200) // the list holds still under the pointer; let it settle

    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(page, dark)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(page, false)
    }
    const center = async (sel: ReturnType<Page['locator']>): Promise<{ x: number; y: number }> => {
      const b = (await sel.boundingBox())!
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    }
    // A real press, travel and release, so the drop target's look can be pictured mid-drag.
    const drag = async (
      from: ReturnType<Page['locator']>,
      to: { x: number; y: number },
      mid?: () => Promise<void>
    ): Promise<void> => {
      await page.mouse.move(5, 5)
      await from.scrollIntoViewIfNeeded()
      await page.waitForTimeout(400)
      // Grab it by its title, where a person would (the hover toolbar takes its right end).
      const fb = (await from.boundingBox())!
      const a = { x: fb.x + Math.min(120, fb.width * 0.3), y: fb.y + Math.min(16, fb.height / 2) }
      await page.mouse.move(a.x, a.y)
      await page.mouse.down()
      await page.mouse.move(a.x - 10, a.y + 4, { steps: 4 })
      await page.mouse.move(to.x, to.y, { steps: 12 })
      await page.waitForTimeout(250)
      if (mid) await mid()
      await page.mouse.up()
      await page.waitForTimeout(300)
    }

    // The full list: a page or To-dos left open in the copy puts the agents in the compact column.
    for (const name of ['Browser', 'Todo', 'Files']) {
      if (!(await page.locator('[data-testid=conductor-compact]:visible').first().isVisible()))
        break
      await page.getByRole('button', { name, exact: true }).first().click()
      await page.waitForTimeout(600)
      if (await page.locator('[data-testid=conductor-compact]:visible').first().isVisible())
        await page.getByRole('button', { name, exact: true }).first().click()
    }
    await page.mouse.move(5, 5)
    await page.waitForTimeout(1500)
    const listed = await panel
      .getByTestId('conductor-session')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-chat')!))
    const onScreen = listed
      .map((id) => sessions.find((s) => s.chatId === id)!)
      .filter((s) => s && s.ticket != null && s.status !== 'closed')
    expect(onScreen.length).toBeGreaterThanOrEqual(3)
    const [a, b, c] = onScreen
    const cardOf = (s: S): ReturnType<Page['locator']> =>
      page
        .locator(
          `[data-testid=conductor-panel]:visible [data-testid=conductor-session][data-chat="${s.chatId}"] .cr-open`
        )
        .first()
    const transcript = main.locator('.easy-scroll').first()
    const tb = (await transcript.boundingBox())!

    // 1 + 2: drag onto the transcript; mid-drag the box lights and names the agent.
    await drag(cardOf(a), { x: tb.x + tb.width / 2, y: tb.y + tb.height / 2 }, async () => {
      await expect(main).toHaveClass(/agent-drag-over/)
      const hint = main.getByTestId('agent-drop-hint')
      await expect(hint).toHaveText(/^Drop to attach (#\d+|[A-Z][A-Z0-9]+-\d+) \S/)
      // Above the box and clear of it, starting at its left edge.
      const hb = (await hint.boundingBox())!
      const ib = (await main.locator('.easy-input-box').first().boundingBox())!
      expect(hb.y + hb.height).toBeLessThanOrEqual(ib.y)
      expect(Math.abs(hb.x - ib.x)).toBeLessThanOrEqual(2)
      console.log('HINT', JSON.stringify(await hint.textContent()), Math.round(ib.y - hb.y - hb.height), 'px above')
      await shoot('1-drag-over-chat')
    })
    await expect(main).not.toHaveClass(/agent-drag/)
    const chips = main.getByTestId('agent-attachment')
    await expect(chips).toHaveCount(1)
    expect(await box.inputValue()).toBe('')
    await expect(box).toBeFocused()
    const first = chips.first()
    console.log('CHIP 1', JSON.stringify(await first.textContent()))
    await expect(first.getByTestId('agent-ref')).toHaveText(/^(#\d+|[A-Z][A-Z0-9]+-\d+)$/)
    await expect(first.locator('.cr-dot')).toHaveCount(1)
    await expect(first.locator('svg').first()).toBeVisible()
    // Above the box, one line: the title is cut with an ellipsis rather than wrapping.
    const cb = (await first.boundingBox())!
    const ib = (await main.locator('.easy-input-box').first().boundingBox())!
    expect(cb.y + cb.height).toBeLessThanOrEqual(ib.y + 1)
    expect(cb.height).toBeLessThan(40)
    await shoot('2-one-chip')

    // 3: a second card, the first again (stays one), a third; × takes one off, Backspace the last.
    await drag(cardOf(b), await center(box))
    await expect(chips).toHaveCount(2)
    await drag(cardOf(a), await center(box))
    await expect(chips).toHaveCount(2)
    await page.keyboard.type('what are these two doing?')
    await shoot('3-two-chips-typed')
    await drag(cardOf(c), await center(box))
    await expect(chips).toHaveCount(3)
    await chips.nth(1).hover()
    await chips.nth(1).getByTestId('agent-attachment-remove').click()
    await expect(chips).toHaveCount(2)
    await drag(cardOf(b), await center(box))
    await expect(chips).toHaveCount(3)
    await box.focus()
    await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0))
    await page.keyboard.press('Backspace') // at the very start: the last attached agent
    await expect(chips).toHaveCount(2)
    const typed = await box.inputValue()
    console.log('TYPED', JSON.stringify(typed))
    expect(typed).toBe('what are these two doing?')

    // 4: what would be sent: each chip becomes `agent <name> "<title>"`. The draft the box keeps
    // is that same expanded text (draftText in EasyChat), so read it back instead of sending.
    const mainId = await page.evaluate(
      async (ws) => (await window.cove.conductorGet(ws))!.chatId,
      pick!.id
    )
    await expect
      .poll(() => page.evaluate((id) => window.cove.draftGet(id), mainId), { timeout: 10_000 })
      .not.toContain(`#${b.ticket}`)
    const draft = await page.evaluate((id) => window.cove.draftGet(id), mainId)
    console.log('DRAFT', JSON.stringify(draft))
    // a and c are attached now (b left once by its × and once by Backspace).
    const lines = draft.split('\n')
    expect(lines[0]).toMatch(new RegExp(`^agent .*#${a.ticket}\\b.*"`))
    expect(lines[1]).toMatch(new RegExp(`^agent .*#${c.ticket}\\b.*"`))
    expect(lines.slice(2).join('\n').trim()).toBe('what are these two doing?')

    // 5: dropped on the list (not a group header): nothing changes, and a click still opens it.
    const before = await box.inputValue()
    const lb = (await panel.boundingBox())!
    await drag(cardOf(a), { x: lb.x + lb.width / 2, y: lb.y + lb.height - 40 })
    expect(await box.inputValue()).toBe(before)
    await expect(chips).toHaveCount(2)
    await expect(main).not.toHaveClass(/agent-drag/)

    // 6: the compact column beside To-dos.
    await page.getByRole('button', { name: 'Todo', exact: true }).first().click()
    const compact = page.locator('[data-testid=conductor-compact]:visible').first()
    await expect(compact).toBeVisible({ timeout: 10_000 })
    await page.mouse.move(5, 5)
    await page.waitForTimeout(3200)
    const ccId0 = onScreen.find((s) => ![a, b, c].includes(s))!.chatId
    const ccard = compact.locator(`[data-testid=conductor-session][data-chat="${ccId0}"]`).first()
    const ccId = await ccard.getAttribute('data-chat')
    // Measured after the To-dos pane has finished sliding in.
    await page.waitForTimeout(1200)
    const mb = (await main.locator('.easy-scroll').first().boundingBox())!
    await drag(ccard, { x: mb.x + mb.width / 2, y: mb.y + mb.height / 2 }, async () => {
      await expect(main).toHaveClass(/agent-drag-over/)
      await shoot('3-compact-drag-over')
    })
    await expect(chips).toHaveCount(3)
    await shoot('4-compact-dropped')
    console.log('COMPACT DROP', ccId, JSON.stringify(await box.inputValue()))
    // A click on a card still opens the agent.
    await page.getByRole('button', { name: 'Todo', exact: true }).first().click()
    await page.waitForTimeout(800)
    await cardOf(b).click()
    await expect(page.getByTestId('agent-docked-chat').first()).toBeVisible({ timeout: 15_000 })
  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
  }
})
