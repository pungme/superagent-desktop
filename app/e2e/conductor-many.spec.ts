import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { expectConductorStyled } from './styled'

/**
 * A wepush-shaped Conductor: 17 agents with tracker keys, Done / Idle / Closed mixed, markdown in
 * the summaries, a permission waiting. The list is grouped on a spine, and To-dos beside it shrink
 * it to the narrow list. SHOT=<folder> saves pictures.
 */
const TITLES = [
  'WD-231 Check ticket',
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

test('a Conductor with 17 agents: grouped list on a spine, narrow beside To-dos', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-many-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-many-proj-'))
  writeFileSync(join(proj, 'README.md'), '# many\n')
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
    const call = async (
      name: string,
      args: Record<string, unknown>,
      chat: string
    ): Promise<void> => {
      const res = await fetch(`${mcp}?ws=${made.ws}&chat=${chat}`, {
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
      })
      await res.text()
    }
    // Summaries (some in raw markdown): those become Done.
    for (let i = 0; i < 8; i++)
      await call(
        'conductor_note_session',
        {
          ticket: 101 + i,
          summary:
            i % 2
              ? "**What's live** — the `invoice` export works. ![image](/tmp/x.png) See [the PR](https://x.y/1)"
              : 'Checked the ticket: all acceptance criteria hold.'
        },
        made.main
      )
    // A summary that repeats itself (the message itself did): shown once on its card.
    await call(
      'conductor_note_session',
      {
        ticket: 109,
        summary: 'Prefix covered. Now the e2e spec.\n\nPrefix covered. Now the e2e spec.'
      },
      made.main
    )
    // Closed: the last two.
    for (const id of made.ids.slice(-2))
      await page.evaluate(([w, c]) => window.cove.conductorClose(w, c), [made.ws, id])
    // A permission waiting (a long script): Needs you.
    void call(
      'permission_prompt',
      {
        tool_name: 'Bash',
        input: {
          command:
            "source ~/.nvm/nvm.sh >/dev/null 2>&1; python3 - <<'E'\nimport json\nprint(json.dumps({'a': 1}))\nE\nnpm run typecheck"
        }
      },
      made.ids[2]
    ).catch(() => undefined)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
    // Hidden panes stay mounted: the panel on screen is the one meant.
    await expect(page.locator('[data-testid="conductor-panel"]:visible')).toHaveCount(1, { timeout: 15_000 })
    await expect(page.locator('[data-testid="conductor-session"]:visible')).toHaveCount(15, { timeout: 15_000 })
    // What it is about before Approve, in the one card of decisions: the plain line (nvm setup
    // skipped), its command a click away, folded to two lines with Show all.
    const appr = page.locator('[data-testid="conductor-escalations"]:visible')
    await expect(appr.getByTestId('approval-line')).toHaveText(
      'wants to run a Python script and 1 more'
    )
    // A card that just came takes no press for a moment.
    await page.waitForTimeout(900)
    await appr.getByTestId('approval-show-command').click()
    await expect(appr.getByTestId('approval-command')).toContainText('python3')
    await expect(appr.getByTestId('approval-careful')).toHaveCount(0)
    await appr.getByTestId('approval-show-all').click()
    await expect(appr.getByTestId('approval-show-all')).toHaveText('Show less')
    await expect(appr.getByTestId('approval-command')).toContainText('npm run typecheck')
    await expect(page.locator('.cd-peek, .cr-line').first()).not.toContainText('**')
    await expect(page.locator('.cr-line', { hasText: '![' })).toHaveCount(0)
    const dup = page.locator('.cr:visible', { hasText: 'Prefix covered' })
    await expect(dup).toHaveCount(1)
    expect(
      (await dup.innerText()).split('Prefix covered. Now the e2e spec').length - 1,
      'the sentence shows once on its card'
    ).toBe(1)
    // The ticket id is in the meta line, not in front of the title; every row has its topic icon.
    await expect(page.locator('.cr-title', { hasText: /^WD-/ })).toHaveCount(0)
    await expect(page.locator('.cr-when:visible', { hasText: 'WD-' }).first()).toBeVisible()
    await expect(page.locator('.cr .cr-icon:visible').first()).toBeVisible()
    await expect(page.locator('.cd-search:visible')).toBeVisible()
    await page.waitForTimeout(600)
    // Real render, production build, both themes: rows, buttons, tiles, pills and the search box are
    // styled, not Chromium defaults.
    for (const theme of ['light', 'dark', 'light']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await expectConductorStyled(page, `Conductor view, ${theme}`)
    }
    if (process.env.SHOT) {
      mkdirSync(process.env.SHOT, { recursive: true })
      await page.screenshot({ path: join(process.env.SHOT, 'many-full.png') })
    }
    // Closed is folded until opened.
    await page.locator('[data-testid="conductor-filter-closed"]:visible').click()
    await expect(page.locator('[data-testid="conductor-session"]:visible')).toHaveCount(2)
    await page.locator('[data-testid="conductor-filter-active"]:visible').click()
    await expect(page.locator('[data-testid="conductor-session"]:visible')).toHaveCount(15)
    // To-dos, then the browser: the view takes the desk, the Conductor chat stays beside it and the
    // agents move to a compact column of the same cards on the right: view | chat | agents.
    const order = async (view: string): Promise<void> => {
      const x = await page.evaluate((sel) => {
        const left = (q: string): number => document.querySelector(q)!.getBoundingClientRect().left
        return {
          view: left(sel),
          chat: left('.split-side-chat'),
          agents: left('[data-testid="conductor-compact"]')
        }
      }, view)
      expect(x.view).toBeLessThan(x.chat)
      expect(x.chat).toBeLessThan(x.agents)
    }
    await page.getByRole('button', { name: 'Todo' }).click()
    await page.waitForTimeout(500)
    await expect(page.locator('.cd-tree.compact:visible')).toBeVisible()
    await expect(page.locator('[data-testid="conductor-session"]:visible')).toHaveCount(15)
    await expect(page.locator('[data-testid="conductor-mainhead"]:visible')).toBeVisible()
    await expectConductorStyled(page, 'compact column beside To-dos', { mini: true })
    await order('.split-side.desk')
    if (process.env.SHOT) await page.screenshot({ path: join(process.env.SHOT, 'many-mini.png') })
    await page.getByRole('button', { name: 'Todo' }).click()
    await page.getByRole('button', { name: 'Browser' }).click()
    await expect(page.locator('[data-testid="conductor-compact"]:visible')).toBeVisible()
    await expect(page.locator('[data-testid="conductor-session"]:visible')).toHaveCount(15)
    await expect(page.locator('.cd-rail, .cd-dot')).toHaveCount(0)
    await order('.split-side.desk')
    // A card opens that agent in the column.
    await page.locator('[data-testid="conductor-session"]:visible').first().locator('.cr-open').click()
    await expect(
      page.locator('[data-testid="conductor-compact"]:visible').getByTestId('conductor-inspector')
    ).toBeVisible()
  } finally {
    await app.close()
    for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
  }
})
