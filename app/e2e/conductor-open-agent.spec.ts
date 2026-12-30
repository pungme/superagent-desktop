import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { decide } from './decide'

/**
 * An opened agent in the Conductor: header (tile, title, status pill, chips, "Agent 3 of N"), the
 * fleet strip (chips, summary, needs-you chip), switching with a click and with the keys, the wire
 * and the pulse that arrives when the Conductor sends it something. SHOT=<folder> saves frames.
 */
async function boot(titles: string[]): Promise<{
  app: Awaited<ReturnType<typeof electron.launch>>
  page: Page
  ids: string[]
  ws: string
  mcp: string
  cleanup: () => void
}> {
  const data = mkdtempSync(join(tmpdir(), 'cove-open-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-open-proj-'))
  writeFileSync(join(proj, 'README.md'), '# open agent\n')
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
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  await expect.poll(() => existsSync(urlFile)).toBe(true)
  const made = await page.evaluate(async (names) => {
    const tree = await window.cove.storeTree()
    const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
    const ids: string[] = []
    for (const n of names) {
      const id = await window.cove.chatCreate(w.id)
      await window.cove.chatUpdate(id, { title: n })
      ids.push(id)
    }
    await window.cove.conductorEnable(w.id, ids)
    return { ws: w.id, ids }
  }, titles)
  return {
    app,
    page,
    ...made,
    mcp: readFileSync(urlFile, 'utf8'),
    cleanup: () => {
      for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
    }
  }
}

/** The cards on screen: the Conductor keeps its other list (full or compact) mounted and hidden. */
const cards = (page: Page): Locator =>
  page.getByTestId('conductor-session').filter({ visible: true })

const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.SHOT) return
  mkdirSync(process.env.SHOT, { recursive: true })
  await page.screenshot({ path: join(process.env.SHOT, `openagent-${name}.png`) })
}

// The event the Conductor's send tool broadcasts from the main process.
const cue = (
  t: { app: Awaited<ReturnType<typeof electron.launch>>; ws: string },
  chatId: string
): Promise<void> =>
  t.app.evaluate(
    ({ BrowserWindow }, p) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('conductor:cue', p)
    },
    { workspaceId: t.ws, chatId, kind: 'send' as const }
  )

for (const [label, count] of [
  ['small', 3],
  ['wepush-17', 17]
] as const) {
  test(`${label}: header, fleet strip, switching, keys, wire pulse`, async () => {
    test.setTimeout(120_000)
    const names = Array.from({ length: count }, (_, i) =>
      i === 0
        ? 'WD-310 Fix the garbled agent transcript view when a very long title wraps over two lines and keeps going'
        : i === 1
          ? 'Pricing page'
          : `WD-${200 + i} Agent number ${i}`
    )
    const t = await boot(names)
    const { page } = t
    // While a view slides, the old one is still in the page for 240 ms: look at the one coming in.
    const pos = page.locator('.cd-view:not(.cd-out)').getByTestId('agent-position')
    try {
      await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
      await expect(cards(page)).toHaveCount(count, { timeout: 15_000 })

      // A worker that needs you (the last agent), so the strip and its chip have one to show.
      const asker = t.ids[count - 1]
      const ask = fetch(`${t.mcp}?ws=${t.ws}&chat=${asker}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'permission_prompt',
            arguments: { tool_name: 'Edit', input: { file_path: '/p/a.ts' } }
          }
        })
      }).then((r) => r.text())
      ask.catch(() => undefined)
      await expect(page.locator('.cr.needs-you')).toHaveCount(1, { timeout: 10_000 })

      // The list shows the one that needs you first. Open the second agent.
      const rows = cards(page)
      const firstId = (await rows.nth(1).getAttribute('data-chat'))!
      await rows.nth(1).locator('.cr-open').click()
      const insp = page.getByTestId('conductor-inspector')
      await expect(insp).toBeVisible()
      await expect(insp).toHaveAttribute('data-chat', firstId)
      await expect(pos).toHaveText(`Agent 2 of ${count} · reporting to Conductor`)
      await expect(page.getByTestId('agent-status')).toBeVisible()
      await expect(page.getByTestId('agent-header').getByTestId('agent-ref')).toHaveText(
        // Its ticket key when it has one (WD-215), else its number (#101).
        /^(#\d+|[A-Z][A-Z0-9]*-\d+)$/
      )
      // Every agent is a chip (icon + id) on one line that scrolls sideways; a "+N" counts only
      // the chips really past the right edge.
      const fleet = page.locator('.cd-view:not(.cd-out) [data-testid=agent-fleet]')
      await expect(fleet.getByTestId('fleet-chip')).toHaveCount(count)
      await expect(fleet.getByTestId('fleet-chip').first().getByTestId('agent-ref')).toBeVisible()
      const row = await fleet.evaluate((el) => {
        const sc = el.querySelector<HTMLElement>('.of-scroll')!
        const tops = new Set(
          [...el.querySelectorAll<HTMLElement>('[data-testid=fleet-chip]')].map((c) => c.offsetTop)
        )
        const edge = sc.getBoundingClientRect().right
        const past = [...el.querySelectorAll<HTMLElement>('[data-testid=fleet-chip]')].filter(
          (c) => c.getBoundingClientRect().right > edge + 0.5
        ).length
        const more = el.querySelector('[data-testid=fleet-more]')?.textContent ?? ''
        return { lines: tops.size, past, more }
      })
      expect(row.lines).toBe(1)
      expect(row.more).toBe(row.past ? `+${row.past}` : '')
      await expect(page.locator('[data-testid=fleet-chip][aria-current=true]')).toHaveAttribute(
        'data-chat',
        firstId
      )
      await expect(
        page.locator('.cd-view:not(.cd-out) [data-testid=fleet-group][data-group=needs-you]')
      ).toHaveText('Needs you1')
      await expect(page.getByTestId('agent-wire')).toBeVisible()
      // No second Needs you banner inside an opened agent: the list's cards are the only place.
      await expect(page.getByTestId('fleet-ask')).toHaveCount(0)
      await page.waitForTimeout(400)
      await shot(page, `${label}-light`)
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
      await page.waitForTimeout(250)
      await shot(page, `${label}-dark`)
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))

      // Hover a chip: its title and step.
      await page.getByTestId('fleet-chip').nth(2).hover()
      await expect(page.getByTestId('fleet-tip')).toBeVisible()
      await shot(page, `${label}-hover`)
      await page.mouse.move(5, 5)

      // A click on a chip switches the agent.
      const third = await page.getByTestId('fleet-chip').nth(2).getAttribute('data-chat')
      await page.getByTestId('fleet-chip').nth(2).click()
      await expect(
        page.locator(`[data-testid=conductor-inspector][data-chat="${third}"]`).last()
      ).toBeVisible()
      await expect(pos).toHaveText(/^Agent 3 of /)

      // ⌘] next; Option + arrows previous / next while no text is being edited.
      await page.keyboard.press('Alt+ArrowLeft')
      await expect(pos).toHaveText(/^Agent 2 of /)
      await page.keyboard.press('Meta+]')
      await expect(pos).toHaveText(/^Agent 3 of /)
      await page.keyboard.press('Alt+ArrowLeft')
      await expect(pos).toHaveText(/^Agent 2 of /)
      await page.keyboard.press('Alt+ArrowRight')
      await expect(pos).toHaveText(/^Agent 3 of /)
      // Inside the agent's own message box Option + arrow is the field's own (a word move): no switch.
      await page.getByTestId('agent-docked-chat').locator('textarea.easy-input').click()
      await page.keyboard.press('Alt+ArrowLeft')
      await expect(pos).toHaveText(/^Agent 3 of /)
      // Esc with text in the agent's box keeps it and the agent (2026-12-01: Esc never discards
      // typed text); in the EMPTY box Esc goes back to the list, and ⌘] comes back to the agent.
      const box = page.getByTestId('agent-docked-chat').locator('textarea.easy-input')
      await box.fill('a note')
      await page.keyboard.press('Escape')
      await expect(box).toHaveValue('a note')
      await expect(pos).toHaveText(/^Agent 3 of /)
      await box.fill('')
      await page.keyboard.press('Escape')
      await expect(
        page.locator('.cd-view:not(.cd-out) [data-testid=conductor-inspector]')
      ).toHaveCount(0)
      await page.keyboard.press('Meta+]')
      await expect(pos).toHaveText(/^Agent 3 of /)
      await page.mouse.click(5, 5)

      // The Conductor sends this agent something: the pulse arrives in its header.
      const here = (await page.getByTestId('conductor-inspector').last().getAttribute('data-chat'))!
      await cue(t, here)
      await expect(page.getByTestId('agent-wire-pulse')).toHaveCount(1)
      await expect(page.locator('.oa-card.cued')).toHaveCount(1)
      await page.waitForTimeout(500)
      await shot(page, `${label}-pulse`)
      await expect(page.locator('.oa-card.cued')).toHaveCount(0, { timeout: 8000 })

      // The strip's tile for that agent jumps there without leaving.
      await page.locator(`[data-testid=fleet-chip][data-chat="${asker}"]`).click()
      await expect(
        page.locator(`[data-testid=conductor-inspector][data-chat="${asker}"]`).last()
      ).toBeVisible()
      await expect(page.locator('.cd-out')).toHaveCount(0)
      await expect(page.getByTestId('agent-header')).toHaveAttribute('data-status', 'needs-you')
      await expect(page.getByTestId('fleet-ask')).toHaveCount(0)
      await page.waitForTimeout(400)
      await shot(page, `${label}-needs-you`)

      // Narrow: the strip still one line (it scrolls), the open agent in view.
      await page.setViewportSize({ width: 760, height: 900 })
      await page.waitForTimeout(400)
      const strip = page.locator('.cd-view:not(.cd-out) .of-scroll')
      // A window this small may show the compact agents column instead.
      if (await strip.count()) {
        const r = await strip.evaluate((el) => {
          const box = el.getBoundingClientRect()
          const here = el.querySelector('.of-chip.here')!.getBoundingClientRect()
          return {
            h: Math.round(box.height),
            inView: here.left >= box.left - 1 && here.right <= box.right + 1
          }
        })
        expect(r.h).toBeLessThanOrEqual(32)
        expect(r.inView).toBe(true)
      }
      await shot(page, `${label}-narrow`)
      await page.setViewportSize({ width: 1440, height: 900 })

      // Back to the list: a real, labelled button with its keys in the tooltip; Esc and ⌘[ do the same.
      // (A window that small went back to the list on its own: open an agent again if so.)
      if (!(await page.getByTestId('conductor-inspector').count())) {
        await cards(page).first().locator('.cr-open').click()
        await expect(page.getByTestId('conductor-inspector').last()).toBeVisible()
      }
      const backBtn = page.locator('.cd-view:not(.cd-out)').getByTestId('conductor-inspector-back')
      await expect(backBtn).toHaveText('All agents')
      await expect(backBtn).toHaveAttribute('title', 'Back to all agents (Esc or ⌘[)')
      expect(await backBtn.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('1px')
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('conductor-inspector')).toHaveCount(0, { timeout: 5000 })
      await cards(page).first().locator('.cr-open').click()
      await expect(page.getByTestId('conductor-inspector').last()).toBeVisible()
      await page.keyboard.press('Meta+[')
      await expect(page.getByTestId('conductor-inspector')).toHaveCount(0, { timeout: 5000 })
      await cards(page).first().locator('.cr-open').click()
      await expect(page.getByTestId('conductor-inspector').last()).toBeVisible()
      await page.locator('.cd-view:not(.cd-out)').getByTestId('conductor-inspector-back').click()
      await expect(page.getByTestId('conductor-inspector')).toHaveCount(0)
      await decide(page, 'approve')
      await ask

      // A state's label in the strip opens the list on that state.
      await cards(page).first().locator('.cr-open').click()
      await expect(page.locator('.cd-out')).toHaveCount(0, { timeout: 5000 })
      // The fixture's agents have no reports, so they are Stopped (rules v10), not Waiting: any
      // state's label does the job.
      const lab = page.locator('.cd-view:not(.cd-out) [data-testid=fleet-group]').first()
      const waiting = Number(await lab.locator('b').textContent())
      await lab.click()
      await expect(page.getByTestId('conductor-inspector')).toHaveCount(0)
      await expect(cards(page)).toHaveCount(waiting)
    } finally {
      await t.app.close()
      t.cleanup()
    }
  })
}
