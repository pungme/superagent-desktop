import { test, expect, _electron as electron } from '@playwright/test'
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
 * An opened agent on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding copies of
 * cove.db and transcripts.sqlite): real titles, long transcripts, a running agent (a stand-in
 * `claude` that never finishes) and a needs-you one. Opt-in; OPENAGENT_SHOTS=<folder> saves the
 * pictures. Read-only for the real data: the app runs on the copy and spawns nothing.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.OPENAGENT_SHOTS
const PROJECT = process.env.OPENAGENT_PROJECT ?? 'wepush'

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

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and OPENAGENT_SHOTS')

test('real data: an opened agent among many', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-oa-fake-'))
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
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(1440, 900)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    const mcp = readFileSync(urlFile, 'utf8')

    // The project, its agents, the one with the longest conversation and the longest title.
    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      const byMsgs = [...live].sort((a, b) => (b.messages ?? 0) - (a.messages ?? 0))
      const byTitle = [...live].sort((a, b) => b.title.length - a.title.length)
      return {
        ws: w.id,
        count: live.length,
        main: st.chatId,
        longest: byMsgs[0].chatId,
        longestMsgs: byMsgs[0].messages ?? 0,
        longTitle: byTitle[0].chatId,
        quiet: live.filter((s) => s.status === 'idle').map((s) => s.chatId),
        pictured: live.find((s) => (s.images ?? []).length > 0)?.chatId ?? null
      }
    }, PROJECT)
    console.log('OPENAGENT real project', JSON.stringify(info))

    // One agent runs (a stand-in that never finishes); another asks for permission.
    const running = info.quiet.find((id) => id !== info.longest && id !== info.longTitle)!
    const asking = info.quiet.filter(
      (id) => ![running, info.longest, info.longTitle].includes(id)
    )[0]
    await page.evaluate(([id]) => void window.cove.conductorSend(id, 'Keep going.'), [running])
    void fetch(`${mcp}?ws=${info.ws}&chat=${asking}`, {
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
          arguments: { tool_name: 'Bash', input: { command: 'npm run build' } }
        }
      })
    })
      .then((r) => r.text())
      .catch(() => undefined)

    // Open the project's Conductor.
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    const mine = rows.filter({ hasText: PROJECT })
    await mine.first().click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await expect(panel.locator('.cr.working')).toHaveCount(1, { timeout: 30_000 })
    // The asking agent needs you; real data may already hold others that do (saved marks, open asks).
    await expect(panel.locator(`.cr.needs-you[data-chat="${asking}"]`)).toHaveCount(1, {
      timeout: 30_000
    })
    expect(await panel.locator('.cr.needs-you').count()).toBeGreaterThanOrEqual(1)
    mkdirSync(OUT!, { recursive: true })
    const shot = async (name: string): Promise<void> => {
      await page.screenshot({ path: join(OUT!, `openagent-${name}.png`) })
    }
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    // A chip of the strip in the view on screen (the one sliding out is still in the page).
    const chip = (id: string): ReturnType<typeof page.locator> =>
      page.locator(`.cd-view:not(.cd-out) [data-testid=fleet-chip][data-chat="${id}"]`)
    const open = async (id: string): Promise<void> => {
      await panel.locator(`.cr[data-chat="${id}"] .cr-open`).click()
      await expect(page.locator('.cd-out')).toHaveCount(0, { timeout: 5000 })
      await expect(
        page.locator(`[data-testid=conductor-inspector][data-chat="${id}"]`)
      ).toBeVisible()
      await page.waitForTimeout(700)
    }

    // 1. The agent with the longest conversation, light and dark.
    await open(info.longest)
    await theme(false)
    await shot('real-long-transcript-light')
    await theme(true)
    await page.waitForTimeout(300)
    await shot('real-long-transcript-dark')

    // 2. The longest title.
    await theme(false)
    await chip(info.longTitle).click()
    await expect(page.locator('.cd-out')).toHaveCount(0, { timeout: 5000 })
    await page.waitForTimeout(600)
    await shot('real-long-title-light')

    // 3. The running agent, with a chip hovered (title and current step).
    await chip(running).click()
    await expect(page.locator('.cd-out')).toHaveCount(0, { timeout: 5000 })
    await page.waitForTimeout(900)
    await shot('real-working-light')
    await theme(true)
    await page.waitForTimeout(300)
    await shot('real-working-dark')
    await theme(false)
    await page
      .locator('.cd-view:not(.cd-out) [data-testid=fleet-chip][data-status=working]')
      .first()
      .hover()
    await page.waitForTimeout(500)
    await shot('real-hover-working')
    await page.mouse.move(5, 5)

    // 4. No second Needs you banner in an opened agent; the strip's tile of a needs-you agent jumps there.
    await expect(page.getByTestId('fleet-ask')).toHaveCount(0)
    await shot('real-needs-you-chip')
    await page
      .locator('[data-testid=fleet-chip]:not([aria-current=true])[data-state=needs-you], [data-testid=fleet-chip]:not([aria-current=true])[data-status=needs-you]')
      .first()
      .click()
    await expect(page.locator('.cd-out')).toHaveCount(0, { timeout: 5000 })
    await page.waitForTimeout(700)
    await shot('real-needs-you-open')
    await theme(true)
    await page.waitForTimeout(300)
    await shot('real-needs-you-dark')
    await theme(false)

    // 4b. An agent with pictures: its own chat, and a picture opens the viewer.
    if (info.pictured) {
      await chip(info.pictured).click()
      await expect(page.locator('.cd-out')).toHaveCount(0, { timeout: 5000 })
      const docked = page.getByTestId('agent-docked-chat')
      await expect(docked).toHaveAttribute('data-desk', info.pictured, { timeout: 10_000 })
      const thumb = docked.locator('.md-img-thumb, .easy-msg-images img').last()
      await thumb.scrollIntoViewIfNeeded()
      await page.waitForTimeout(500)
      await shot('real-images-light')
      await theme(true)
      await page.waitForTimeout(300)
      await shot('real-images-dark')
      await theme(false)
      // The strip chip just clicked keeps its hover card over the transcript: move off it first.
      await page.mouse.move(5, 5)
      await page.waitForTimeout(300)
      await thumb.click()
      await expect(page.locator('.easy-lightbox img')).toBeVisible({ timeout: 10_000 })
      await page.waitForTimeout(400)
      await shot('real-image-viewer')
      await page.locator('.easy-lightbox').getByRole('button', { name: /close/i }).first().click()
      await expect(page.locator('.easy-lightbox')).toHaveCount(0)
    }

    // 5. The Conductor sends this agent something: the pulse arrives.
    const here = (await page.getByTestId('conductor-inspector').last().getAttribute('data-chat'))!
    await app.evaluate(
      ({ BrowserWindow }, p) => {
        for (const w of BrowserWindow.getAllWindows()) w.webContents.send('conductor:cue', p)
      },
      { workspaceId: info.ws, chatId: here, kind: 'send' as const }
    )
    await page.waitForTimeout(430)
    await shot('real-pulse-mid')

    // 6. Narrow window: the strip is dots.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(900, 800)
    })
    await page.waitForTimeout(900)
    await shot('real-narrow-light')
    await theme(true)
    await page.waitForTimeout(300)
    await shot('real-narrow-dark')
    expect(info.count).toBeGreaterThan(3)
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
  }
})
