import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The visible fixes from the review of 3899e8ed, on a COPY of the user's real stores
 * (COVE_PERF_DATA = a folder holding copies of cove.db and transcripts.sqlite): the browser's
 * toolbar inside its pane at a narrow width, no chat-layout toggle in the Conductor, the picture
 * marker's tooltip, and the image viewer over the opened agent's chat. Opt-in;
 * FIX_SHOTS=<folder> saves the pictures, light and dark, normal and narrow.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FIX_SHOTS
const PROJECT = process.env.FIX_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and FIX_SHOTS')

test('real data: the review fixes, light and dark, normal and narrow', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-fix-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(fake, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    const size = async (w: number, h: number): Promise<void> => {
      await app.evaluate(
        ({ BrowserWindow }, [a, b]) => {
          BrowserWindow.getAllWindows()[0].setSize(a, b)
        },
        [w, h]
      )
      await page.waitForTimeout(700)
    }
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    mkdirSync(OUT!, { recursive: true })
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    const shots = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
    }

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })

    // The Conductor's header: no chat-layout toggle (it does nothing there).
    await expect(page.locator('.tile-layout-toggle')).toHaveCount(0)

    // The browser opens: agents go to the compact column; the toolbar stays inside its pane.
    const compact = page.getByTestId('conductor-compact')
    // The copy remembers whether the browser was left open: only open it when it is closed.
    if (!(await compact.isVisible()))
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.tile-layout-toggle')).toHaveCount(0)
    const inside = async (): Promise<void> => {
      const r = await page.evaluate(() => {
        const bar = document.querySelector('[data-testid=browser-toolbar]') as HTMLElement
        const pane = bar.closest('.browser-pane') as HTMLElement
        const chat = document.querySelector('.split-side-chat') as HTMLElement
        const close = bar.querySelector('.browser-close-btn') as HTMLElement | null
        const p = pane.getBoundingClientRect()
        const c = close?.getBoundingClientRect()
        return {
          paneL: p.left,
          paneR: p.right,
          chatL: chat.getBoundingClientRect().left,
          closeL: c?.left ?? null,
          closeR: c?.right ?? null
        }
      })
      console.log('FIX toolbar', JSON.stringify(r))
      if (r.closeR !== null) {
        expect(r.closeR).toBeLessThanOrEqual(r.paneR + 1)
        expect(r.closeL!).toBeGreaterThanOrEqual(r.paneL - 1)
      }
    }
    for (const [w, h, name] of [
      [1440, 900, 'normal'],
      [1100, 800, 'narrow-1100'],
      [980, 760, 'narrow-980']
    ] as const) {
      await size(w, h)
      await expect(compact).toBeVisible()
      await inside()
      await shots(`browser-${name}`)
    }
    await size(1440, 900)

    // The compact marker of an agent with pictures says how many.
    const dot = compact.getByTestId('conductor-img-dot').first()
    if ((await dot.count()) > 0) {
      await expect(dot).toHaveAttribute('title', /^\d+ pictures? in this agent's chat$/)
    }
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toHaveCount(0, { timeout: 5000 })

    // An opened agent with pictures: the Account pill row (when it has a choice) and the
    // viewer covering the chat's "↓" button.
    const pictured = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      return st.sessions.find((s) => s.status !== 'closed' && (s.images ?? []).length > 0)?.chatId
    }, PROJECT)
    if (pictured) {
      await panel.locator(`.cr[data-chat="${pictured}"] .cr-open`).click()
      const docked = page.getByTestId('agent-docked-chat')
      await expect(docked).toHaveAttribute('data-desk', pictured, { timeout: 15_000 })
      await page.waitForTimeout(800)
      console.log('FIX account row', await page.getByTestId('conductor-inspector-account').count())
      await shots('open-agent')
      await docked.locator('.easy-scroll').evaluate((el) => {
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }))
        el.scrollTop = 0
      })
      await page.waitForTimeout(300)
      const thumb = docked.locator('.md-img-thumb, .easy-msg-images img').first()
      if ((await thumb.count()) > 0) {
        await thumb.scrollIntoViewIfNeeded()
        await thumb.click()
        const box = page.locator('.easy-lightbox')
        await expect(box.locator('img')).toBeVisible({ timeout: 10_000 })
        expect(await box.evaluate((el) => el.parentElement === document.body)).toBe(true)
        // Nothing of the chat is above the viewer at the "↓" button's place.
        const covered = await page.evaluate(() => {
          const d = document.querySelector('.easy-scrolldown') as HTMLElement | null
          if (!d) return 'no-button'
          const r = d.getBoundingClientRect()
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return top?.closest('.easy-lightbox') ? 'covered' : 'drawn-over'
        })
        console.log('FIX scrolldown under viewer:', covered)
        expect(covered).not.toBe('drawn-over')
        await shots('lightbox')
        await box.getByRole('button', { name: /close/i }).first().click()
      }
    }
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
  }
})
