import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Reordering the sidebar's Conductor cards on a COPY of the user's real stores (COVE_PERF_DATA =
 * a folder with copies of cove.db and transcripts.sqlite, -wal/-shm too when there; cloned per run).
 * Checks: a press-and-release still opens a Conductor; a drag moves a card and does NOT open it;
 * the order is saved (survives a restart) and drives ⌥⌘↓ and ⌘1; ⌃⌥⌘↑/↓ (Go menu) moves the
 * Conductor on screen; Esc cancels a drag; the list scrolls when a card is held near its edge.
 * REORDER_SHOTS=<folder> saves a frame sequence of a drag, light and dark. Opt-in; spawns nothing.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.REORDER_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

async function launch(
  data: string,
  fake: string
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_CLAUDE_BIN: fake, NODE_ENV: 'production' }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.sidebarCollapsed', '0')
  })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 60_000 })
  await expect(page.getByTestId('sidebar-conductor-row').first()).toBeVisible({ timeout: 60_000 })
  return { app, page }
}

const order = (page: Page): Promise<string[]> =>
  page
    .getByTestId('sidebar-conductor-row')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.ws ?? ''))
const saved = (page: Page): Promise<string[]> =>
  page.evaluate(async () => (await window.cove.conductorOverview()).map((r) => r.workspaceId))
// What a menu item sends (main/menu.ts `send`); sent straight to the window, as a quiet test run
// has no focused window for the item's own click to reach.
const CHANNEL: Record<string, string> = {
  'Move Conductor Up': 'menu:conductor-move-up',
  'Move Conductor Down': 'menu:conductor-move-down',
  "Next Project's Conductor": 'menu:conductor-next',
  'Project 1': 'menu:project-1',
  'Project 3': 'menu:project-3'
}
const menu = async (app: ElectronApplication, label: string): Promise<void> => {
  // The item is in the Go menu with its key.
  const key = await app.evaluate(({ Menu }, l) => {
    const walk = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const i of items) {
        if (i.label === l) return i
        const s = i.submenu ? walk(i.submenu.items) : undefined
        if (s) return s
      }
      return undefined
    }
    return walk(Menu.getApplicationMenu()!.items)?.accelerator ?? null
  }, label)
  expect(key, label).toBeTruthy()
  await app.evaluate(
    ({ BrowserWindow }, ch) => BrowserWindow.getAllWindows()[0].webContents.send(ch),
    CHANNEL[label]
  )
}
const activeWs = (page: Page): Promise<string | null> =>
  page.evaluate(
    () =>
      (document.querySelector('[data-testid="sidebar-conductor-row"].active') as HTMLElement | null)
        ?.dataset.ws ?? null
  )

test('real data: reorder the sidebar Conductors', async () => {
  test.setTimeout(420_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-reorder-data-'))
  for (const f of [
    'cove.db',
    'cove.db-wal',
    'cove.db-shm',
    'transcripts.sqlite',
    'transcripts.sqlite-wal',
    'transcripts.sqlite-shm'
  ])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const dir = mkdtempSync(join(tmpdir(), 'cove-reorder-fake-'))
  writeFileSync(join(dir, 'claude'), FAKE)
  chmodSync(join(dir, 'claude'), 0o755)
  const fake = join(dir, 'claude')
  if (OUT) mkdirSync(OUT, { recursive: true })

  let { app, page } = await launch(data, fake)
  try {
    const rows = page.getByTestId('sidebar-conductor-row')
    const start = await order(page)
    console.log('Conductors on the real store:', start.length)
    expect(start.length).toBeGreaterThanOrEqual(3)
    await page.waitForTimeout(3000) // icons

    // 1. A plain click still opens a Conductor.
    await rows.nth(1).locator('.sidebar-conductor-name').click()
    await expect.poll(() => activeWs(page), { timeout: 20_000 }).toBe(start[1])

    // 2. A drag moves card 0 below card 2 and opens nothing.
    const box = async (i: number): Promise<{ x: number; y: number; h: number }> => {
      const b = (await rows.nth(i).boundingBox())!
      return { x: b.x + b.width / 2, y: b.y + b.height / 2, h: b.height }
    }
    const shot = async (name: string): Promise<void> => {
      if (!OUT) return
      const s = (await page.getByTestId('sidebar-conductor').boundingBox())!
      await page.screenshot({
        path: join(OUT, `${name}.png`),
        clip: {
          x: 0,
          y: Math.max(0, s.y - 8),
          width: Math.ceil(s.x + s.width + 8),
          height: Math.min(560, 900 - s.y)
        }
      })
    }
    const drag = async (
      theme: 'light' | 'dark',
      from: number,
      to: number,
      frames: boolean
    ): Promise<void> => {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      const style = await page.addStyleTag({
        content: `.sidebar{background:${theme === 'dark' ? '#26272e' : '#ececef'}!important}`
      })
      await page.waitForTimeout(300)
      const a = await box(from)
      const b = await box(to)
      if (frames) await shot(`${theme}-0-rest`)
      await page.mouse.move(a.x, a.y - 20)
      await page.mouse.down()
      const steps = 12
      for (let s = 1; s <= steps; s++) {
        // The card's middle ends a little past the target's middle, in the direction of travel.
        const dy = b.y - a.y + Math.sign(b.y - a.y) * b.h * 0.3
        await page.mouse.move(a.x + 2, a.y - 20 + (dy * s) / steps)
        if (frames && (s === 2 || s === 6 || s === 12)) {
          await page.waitForTimeout(200)
          await shot(`${theme}-${s === 2 ? 1 : s === 6 ? 2 : 3}-drag-${s}`)
        }
      }
      if (frames) {
        const slot = page.getByTestId('sidebar-conductor-drop')
        await expect(slot).toBeVisible()
      }
      await page.mouse.up()
      if (frames) {
        await page.waitForTimeout(90)
        await shot(`${theme}-4-landing`)
        await page.waitForTimeout(400)
        await shot(`${theme}-5-dropped`)
      }
      await style.evaluate((el) => el.remove())
    }
    await drag('light', 0, 2, true)
    const afterDrag = [start[1], start[2], start[0], ...start.slice(3)]
    await expect.poll(() => order(page)).toEqual(afterDrag)
    await expect.poll(() => saved(page)).toEqual(afterDrag)
    expect(await activeWs(page)).toBe(start[1]) // the drag opened nothing
    expect(await page.getByTestId('sidebar-conductor-drop').count()).toBe(0)

    // Dark: drag it back up to the top.
    await drag('dark', 2, 0, true)
    await expect.poll(() => order(page)).toEqual(start)
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))

    // 3. Esc mid-drag puts it back.
    const a = await box(0)
    await page.mouse.move(a.x, a.y - 20)
    await page.mouse.down()
    await page.mouse.move(a.x, a.y + 60, { steps: 6 })
    await page.mouse.move(a.x, a.y + 200, { steps: 6 })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.waitForTimeout(400)
    expect(await order(page)).toEqual(start)

    // 4. A tiny wobble (under the threshold) is still a click.
    const c = await box(2)
    await page.mouse.move(c.x, c.y - 20)
    await page.mouse.down()
    await page.mouse.move(c.x + 2, c.y - 18)
    await page.mouse.up()
    await expect.poll(() => activeWs(page), { timeout: 20_000 }).toBe(start[2])

    // 5. ⌃⌥⌘↑ (Go → Move Conductor Up) on the Conductor on screen (start[2]) → index 1.
    await menu(app, 'Move Conductor Up')
    const up = [start[0], start[2], start[1], ...start.slice(3)]
    await expect.poll(() => order(page)).toEqual(up)
    await expect.poll(() => saved(page)).toEqual(up)
    await menu(app, 'Move Conductor Down')
    await expect.poll(() => order(page)).toEqual(start)
    await menu(app, 'Move Conductor Up')
    await expect.poll(() => order(page)).toEqual(up)

    // 6. The order drives ⌥⌘↓ and ⌘1/⌘2.
    await menu(app, 'Project 1')
    await expect.poll(() => activeWs(page), { timeout: 20_000 }).toBe(up[0])
    await menu(app, "Next Project's Conductor")
    await expect.poll(() => activeWs(page), { timeout: 20_000 }).toBe(up[1])
    await menu(app, 'Project 3')
    await expect.poll(() => activeWs(page), { timeout: 20_000 }).toBe(up[2])

    // 7. Auto-scroll: a short window, hold the first card at the bottom edge.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 460))
    await page.waitForTimeout(800)
    const scroller = page.locator('.sidebar-scroll')
    const sb = (await scroller.boundingBox())!
    const top0 = await scroller.evaluate((e) => e.scrollTop)
    const f = await box(0)
    await page.mouse.move(f.x, f.y - 20)
    await page.mouse.down()
    await page.mouse.move(f.x, sb.y + sb.height - 10, { steps: 10 })
    await page.waitForTimeout(900)
    const top1 = await scroller.evaluate((e) => e.scrollTop)
    if (OUT) await page.screenshot({ path: join(OUT, 'light-6-autoscroll.png') })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    console.log('auto-scroll moved the sidebar by', top1 - top0, 'px')
    expect(top1).toBeGreaterThan(top0)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))

    // 8. Survives a restart.
    await app.close()
    ;({ app, page } = await launch(data, fake))
    await expect.poll(() => order(page), { timeout: 30_000 }).toEqual(up)
    if (OUT) {
      await page.waitForTimeout(3000)
      for (const t of ['light', 'dark'] as const) {
        await page.evaluate((th) => document.documentElement.setAttribute('data-theme', th), t)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT, `${t}-7-after-restart-window.png`) })
      }
    }
  } finally {
    await app.close().catch(() => undefined)
  }
})
