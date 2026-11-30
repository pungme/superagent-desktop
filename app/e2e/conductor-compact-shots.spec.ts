import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { expectConductorStyled } from './styled'

/**
 * The compact agents column: with the browser, To-dos or a file open, Main reads
 * view | Conductor chat | agents, the agents as the same cards as the full list, smaller.
 * 3 and 17 wepush-shaped agents, light and dark, wide and narrow windows, the column dragged
 * below its minimum. Pictures to COMPACT_SHOTS=<folder> (always checks the order and the styles).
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

const out = process.env.COMPACT_SHOTS

for (const count of [3, 17]) {
  test(`compact agents column, ${count} agents: view | chat | agents`, async () => {
    test.setTimeout(180_000)
    const data = mkdtempSync(join(tmpdir(), 'cove-compact-data-'))
    const proj = mkdtempSync(join(tmpdir(), 'cove-compact-proj-'))
    writeFileSync(join(proj, 'README.md'), '# compact\n\nThe agents column beside a file.\n')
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
      await page.evaluate(() => {
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.connectionsOffered', '1')
        localStorage.setItem('cove.e2e', '1')
      })
      await page.setViewportSize({ width: 1440, height: 900 })
      await expect.poll(() => existsSync(urlFile)).toBe(true)
      const mcp = readFileSync(urlFile, 'utf8')
      const names = TITLES.slice(0, count)
      const made = await page.evaluate(async (n) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
        const ids: string[] = []
        for (const t of n) {
          const id = await window.cove.chatCreate(w.id)
          await window.cove.chatUpdate(id, { title: t })
          ids.push(id)
        }
        const st = await window.cove.conductorEnable(w.id, ids)
        return { ws: w.id, ids, main: st!.chatId }
      }, names)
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
      for (let i = 0; i < Math.min(8, count - 1); i++)
        await call(
          'conductor_note_session',
          {
            ticket: 101 + i,
            summary:
              i % 2
                ? "**What's live** — the `invoice` export works for every advertiser. See [the PR](https://x.y/1)"
                : 'Checked the ticket: all acceptance criteria hold, the e2e spec covers the edge cases.'
          },
          made.main
        )
      if (count > 5)
        for (const id of made.ids.slice(-2))
          await page.evaluate(([w, c]) => window.cove.conductorClose(w, c), [made.ws, id])
      void call(
        'permission_prompt',
        { tool_name: 'Bash', input: { command: 'npm run typecheck' } },
        made.ids[count > 3 ? 2 : 1]
      ).catch(() => undefined)
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 20_000 })
      await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
      await expect(page.getByTestId('conductor-panel')).toBeVisible({ timeout: 15_000 })
      const live = count > 5 ? count - 2 : count
      await expect(page.getByTestId('conductor-session')).toHaveCount(live, { timeout: 15_000 })
      const shot = async (name: string): Promise<void> => {
        if (!out) return
        mkdirSync(out, { recursive: true })
        await page.waitForTimeout(450)
        await page.screenshot({ path: join(out, `compact-${count}-${name}.png`) })
      }
      const theme = (t: string): Promise<void> =>
        page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
      const order = async (view: string): Promise<void> => {
        const x = await page.evaluate((sel) => {
          const box = (q: string): DOMRect => document.querySelector(q)!.getBoundingClientRect()
          return {
            view: box(sel).left,
            chat: box('.split-side-chat').left,
            chatW: box('.split-side-chat').width,
            agents: box('[data-testid="conductor-compact"]').left,
            right: box('[data-testid="conductor-compact"]').right
          }
        }, view)
        expect(x.view).toBeLessThan(x.chat)
        expect(x.chat).toBeLessThan(x.agents)
        expect(x.chatW).toBeGreaterThan(200)
        expect(x.right).toBeLessThanOrEqual(1440 + 1)
      }
      const compact = page.getByTestId('conductor-compact')
      const views: [string, string, string][] = [
        ['todos', 'Todo', '.split-side.desk'],
        ['browser', 'Browser', '.split-side.desk'],
        ['files', 'Files', '.files-side']
      ]
      for (const [name, button, sel] of views) {
        await page.getByRole('button', { name: button, exact: true }).first().click()
        if (name === 'files') {
          await page.locator('.files-side').getByText('README.md').first().click()
        }
        await expect(compact).toBeVisible()
        await expect(page.locator('.cd-rail, .cd-dot')).toHaveCount(0)
        await expect(compact.getByTestId('conductor-session')).toHaveCount(live)
        await order(sel)
        await expectConductorStyled(page, `compact beside ${name}`, { mini: true })
        await expect(compact.getByTestId('conductor-approve')).toHaveCount(1)
        for (const t of ['light', 'dark']) {
          await theme(t)
          await page.setViewportSize({ width: 1440, height: 900 })
          await shot(`${name}-wide-${t}`)
          await page.setViewportSize({ width: 1024, height: 720 })
          await page.waitForTimeout(300)
          await expect(compact).toBeVisible()
          await shot(`${name}-narrow-${t}`)
        }
        await page.setViewportSize({ width: 1440, height: 900 })
        await theme('light')
        // Close the view again (Files: the file, then the tree).
        if (name === 'files') {
          await page
            .locator('.file-viewer-close')
            .first()
            .click()
            .catch(() => undefined)
          await page.getByRole('button', { name: 'Files', exact: true }).first().click()
        } else await page.getByRole('button', { name: button, exact: true }).first().click()
        await expect(page.getByTestId('conductor-compact')).toHaveCount(0, { timeout: 5000 })
      }
      // Dragged below its minimum: tile and title, never bare circles; a card still opens.
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
      const h = (await page.getByTestId('conductor-compact-handle').boundingBox())!
      await page.mouse.move(h.x + h.width / 2, h.y + 300)
      await page.mouse.down()
      await page.mouse.move(h.x + 120, h.y + 300, { steps: 6 })
      await page.mouse.up()
      await expect(compact).toHaveClass(/slim/)
      await expect(compact.locator('.cr-title').first()).toBeVisible()
      await expect(compact.locator('.cr-icon').first()).toBeVisible()
      for (const t of ['light', 'dark']) {
        await theme(t)
        await shot(`browser-slim-${t}`)
      }
      await theme('light')
      await page.getByTestId('conductor-compact-handle').dblclick()
      await compact.getByTestId('conductor-session').nth(1).locator('.cr-open').click()
      await expect(compact.getByTestId('conductor-inspector')).toBeVisible()
      await shot('browser-inspect-light')
    } finally {
      await app.close()
      for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
    }
  })
}
