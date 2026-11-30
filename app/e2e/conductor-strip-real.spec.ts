import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  chmodSync,
  rmSync,
  existsSync,
  readFileSync
} from 'fs'
import { tmpdir } from 'os'

/**
 * The agents strip above an opened agent, on a COPY of the user's real stores (COVE_PERF_DATA =
 * a folder holding copies of cove.db and transcripts.sqlite; 25+ agents is the point). One agent
 * runs (a stand-in `claude` that never finishes), one asks for permission, and the running one is
 * open. STRIP_SHOTS=<folder> saves 2x crops of the strip and whole windows: light and dark, a
 * normal window, a narrow one, and the compact column beside the browser. Opt-in, spawns nothing
 * real; the app writes only to the copy.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.STRIP_SHOTS
const PROJECT = process.env.STRIP_PROJECT ?? 'wepush'
/** The fewest live agents the project must have (25+ is the point; 4 for the person's own view). */
const MIN = Number(process.env.STRIP_MIN ?? 25)
/** STRIP_LIVE=0: open an agent as the store has it, nothing made to run or ask. */
const LIVE = process.env.STRIP_LIVE !== '0'
/** Another build (a "before" picture). */
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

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

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and STRIP_SHOTS')

/** The app's own theme switch (the window's vibrancy follows), as Settings sets it. */
const theme = (page: Page, dark: boolean): Promise<void> =>
  page.evaluate((d) => {
    const t = d ? 'dark' : 'light'
    localStorage.setItem('cove.theme', t)
    window.cove.setTheme?.(t)
    document.documentElement.setAttribute('data-theme', t)
  }, dark)

/** The strip's row of the inspector on screen, with the spine's root dot at its left. */
async function crop(page: Page, path: string): Promise<void> {
  const head = page.locator('.cd-view:not(.cd-out) .oa-top .cd-insp-head').last()
  const box = (await head.boundingBox())!
  const top = page.locator('.cd-view:not(.cd-out) .oa-top').last()
  const tb = (await top.boundingBox())!
  const x = Math.max(0, tb.x - 8)
  const vw = page.viewportSize()?.width ?? (await page.evaluate(() => window.innerWidth))
  await page.screenshot({
    path,
    clip: {
      x,
      y: box.y - 8,
      width: Math.min(box.x + box.width + 8, vw) - x,
      height: box.height + 16
    }
  })
}

test('real data: the agents strip above an opened agent', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-strip-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(fake, 'mcp-url.txt')
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'index.js')],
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
      // A wide agents pane first, like the user's crop (the default split comes second).
      localStorage.setItem('cove.conductor.chatWidth', '360')
      localStorage.setItem('cove.theme', 'light')
    })
    const size = (w: number, h: number): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
        [w, h]
      )
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    const mcp = readFileSync(urlFile, 'utf8')

    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      return {
        ws: w.id,
        count: live.length,
        quiet: live
          .filter((s) => s.state !== 'needs-you' && s.state !== 'working')
          .map((s) => s.chatId)
      }
    }, PROJECT)
    console.log('STRIP real project', JSON.stringify(info))
    expect(info.count).toBeGreaterThanOrEqual(MIN)

    // One agent runs, another asks for permission (an Approve / Deny on its card).
    const [running, asking, asking2] = info.quiet
    if (LIVE)
      await page.evaluate(([id]) => void window.cove.conductorSend(id, 'Keep going.'), [running])
    for (const [i, id] of (LIVE ? [asking, asking2] : []).entries()) {
      void fetch(`${mcp}?ws=${info.ws}&chat=${id}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: i + 1,
          method: 'tools/call',
          params: {
            name: 'permission_prompt',
            arguments: { tool_name: 'Bash', input: { command: 'npm run build' } }
          }
        })
      })
        .then((r) => r.text())
        .catch(() => undefined)
    }

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await expect(panel.locator(`.cr[data-chat="${running}"]${LIVE ? '.working' : ''}`)).toHaveCount(
      1,
      { timeout: 30_000 }
    )
    if (LIVE)
      await expect(panel.locator(`.cr[data-chat="${asking}"].needs-you`)).toHaveCount(1, {
        timeout: 30_000
      })
    await panel.locator(`.cr[data-chat="${running}"] .cr-open`).click()
    await expect(page.locator('.cd-out')).toHaveCount(0, { timeout: 5000 })
    await expect(
      page.locator(`[data-testid=conductor-inspector][data-chat="${running}"]`)
    ).toBeVisible()
    await page.waitForTimeout(900)

    mkdirSync(OUT!, { recursive: true })
    const both = async (name: string): Promise<void> => {
      const shown = page.locator('.cd-view:not(.cd-out) .oa-top .cd-insp-head').last()
      if (!(await shown.isVisible().catch(() => false))) {
        console.log('STRIP', name, 'no opened agent on screen at this size: skipped')
        return
      }
      for (const dark of [false, true]) {
        await theme(page, dark)
        await page.waitForTimeout(350)
        const t = dark ? 'dark' : 'light'
        await crop(page, join(OUT!, `strip-${name}-${t}.png`))
        console.log(
          'STRIP fit',
          name,
          t,
          await page
            .locator('.cd-view:not(.cd-out) [data-testid=agent-fleet]')
            .last()
            .evaluate((el) => {
              const row = el.querySelector<HTMLElement>('.of-groups, .of-scroll')!
              const g = [...el.querySelectorAll<HTMLElement>('.of-grp')].map((x) =>
                Math.round(x.getBoundingClientRect().width)
              )
              return JSON.stringify({
                real: Math.round(el.getBoundingClientRect().width),
                scroll: row.scrollWidth,
                client: row.clientWidth,
                g,
                head: [...el.parentElement!.children].map(
                  (c) => `${c.className}:${Math.round(c.getBoundingClientRect().width)}`
                ),
                headW: Math.round(el.parentElement!.getBoundingClientRect().width),
                labs: [...el.querySelectorAll<HTMLElement>('.of-lab')].map((x) =>
                  Math.round(x.getBoundingClientRect().width)
                )
              })
            })
        )
        await page.screenshot({ path: join(OUT!, `window-${name}-${t}.png`) })
      }
      await theme(page, false)
    }

    // 1. A wide agents pane, then the default split.
    await both('wide')
    await page
      .locator('[data-testid=conductor-split-handle]:visible')
      .first()
      .dispatchEvent('dblclick')
    await page.waitForTimeout(700)
    await both('normal')
    // The strip never scrolls sideways: what does not fit is a "+N".
    const fleet = page.locator('.cd-view:not(.cd-out) [data-testid=agent-fleet]').last()
    const overflow = await fleet.evaluate((el) => {
      const s = el.querySelector<HTMLElement>('.of-scroll, .of-groups')
      return s ? s.scrollWidth - s.clientWidth : 0
    })
    console.log('STRIP sideways overflow (px)', overflow)

    // 2. Hover: the agent's title in a tooltip.
    // Words come first: a tight row may show no tiles at all.
    if ((await fleet.getByTestId('fleet-chip').count()) > 0)
      await fleet.getByTestId('fleet-chip').last().hover()
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(OUT!, 'window-hover-light.png') })
    await page.mouse.move(5, 5)

    // 3. A narrow window.
    await size(900, 800)
    await page.waitForTimeout(900)
    await both('narrow')

    // 4. Beside the browser: the agents move to the compact column.
    await size(1440, 900)
    await page.waitForTimeout(600)
    const back = page.getByTestId('conductor-inspector-back').last()
    if (await back.isVisible().catch(() => false)) await back.click()
    await page.waitForTimeout(500)
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    const compact = page.getByTestId('conductor-compact')
    await expect(compact).toBeVisible({ timeout: 10_000 })
    await compact.locator(`.cr[data-chat="${running}"] .cr-open`).click()
    await expect(compact.getByTestId('conductor-inspector')).toBeVisible()
    await page.waitForTimeout(900)
    await both('browser')
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
  }
})
