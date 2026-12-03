import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * 2026-12-03, "why this doesnt show up": the Conductor relayed #296's report with two screenshots
 * from that agent's worktree (`.worktrees/wt-…/.superagent/spine/zoom-stopped-after-*.png`). By the
 * time the person read it the folder was gone, and the chat showed two grey chips. Copies of shown
 * pictures were made only when a window first drew them, and nobody had opened that report yet.
 *
 * On a COPY of the real stores (COVE_PERF_DATA, cloned with `cp -c`), in the person's real project
 * (REPLY_PROJECT, default superagent): a real agent (a stand-in claude) reports two screenshots that
 * sit in a worktree-shaped `.superagent/` folder and a third that never existed. No window draws the
 * reply (checked: files:thumbnail is never asked for those paths). The folder is then deleted, as the
 * agent's own cleanup did. Opening the agent must show both thumbnails, and the third as a clear
 * "Picture no longer on disk" placeholder.
 * REPLY_SHOTS=<folder> saves light and dark. Launched through quiet-launch.cjs.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.REPLY_SHOTS
const PROJECT = process.env.REPLY_PROJECT ?? 'superagent'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
/** Two real screenshots of the app to stand in for #296's. */
const PICTURES = (
  process.env.REPLY_PICTURES ??
  '/Users/pungme/HOBBY/superagent/sidebar-redesign.png,/Users/pungme/HOBBY/superagent/worktree-card.png'
).split(',')

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Title'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    out({ type: 'assistant', message: { id: 'a' + Date.now(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: process.env.REPLY_TEXT }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

test.skip(!DATA, 'set COVE_PERF_DATA')

async function shots(page: Page, name: string): Promise<void> {
  if (!OUT) return
  mkdirSync(OUT, { recursive: true })
  for (const dark of [false, true]) {
    await page.evaluate(
      (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
      dark
    )
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
  }
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
}

test('real data: pictures an agent reported survive its folder being cleaned up', async () => {
  test.setTimeout(300_000)
  for (const p of PICTURES) expect(existsSync(p), p).toBe(true)
  // A worktree-shaped folder like #296's, with its screenshots in .superagent/spine.
  const project = mkdtempSync(join(tmpdir(), 'cove-replypics-proj-'))
  const spineDir = join(project, '.worktrees', 'wt-repro', '.superagent', 'spine')
  mkdirSync(spineDir, { recursive: true })
  const light = join(spineDir, 'zoom-stopped-after-light.png')
  const dark = join(spineDir, 'zoom-stopped-after-dark.png')
  copyFileSync(PICTURES[0], light)
  copyFileSync(PICTURES[1] ?? PICTURES[0], dark)
  const never = join(spineDir, 'zoom-stopped-before.png')
  const text =
    'The rectangle is fixed (#296) and on main. Stopped, Later and Closed agents end in a hollow ring.\n\n' +
    `![After, light](${light}) ![After, dark](${dark})\n\n` +
    `And the one from before: ![Before](${never})\n\n` +
    'It goes into the next beta.\n\nDONE'

  const fake = mkdtempSync(join(tmpdir(), 'cove-replypics-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-replypics-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const launcher = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), launcher)
  const app = await electron.launch({
    args: [launcher],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      REPLY_TEXT: text,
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
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    // Every picture the window asks main for, so the test knows the reply was never drawn.
    await app.evaluate(({ ipcMain }) => {
      const handlers = (
        ipcMain as unknown as { _invokeHandlers?: Map<string, (...a: unknown[]) => unknown> }
      )._invokeHandlers
      const g = globalThis as unknown as { __thumbAsks: string[] }
      g.__thumbAsks = []
      const fn = handlers?.get('files:thumbnail')
      if (!handlers || !fn) throw new Error('no files:thumbnail handler to watch')
      handlers.set('files:thumbnail', (...a: unknown[]) => {
        g.__thumbAsks.push(String(a[1]))
        return fn(...a)
      })
    })
    const asked = (): Promise<string[]> =>
      app.evaluate(() => (globalThis as unknown as { __thumbAsks: string[] }).__thumbAsks)

    const ws = await page.evaluate(async (name) => {
      const list = await window.cove.dotProjects()
      return list.find((p) => p.name === name)?.id ?? null
    }, PROJECT)
    expect(ws, PROJECT).toBeTruthy()
    const state = await page.evaluate((w) => window.cove.conductorGet(w), ws!)
    const open = state!.sessions.filter((s) => s.status !== 'closed' && s.state !== 'working')
    console.log(`${PROJECT}: ${state!.sessions.length} agents, ${open.length} open and not working`)
    const target = open[0]
    expect(target, 'an open agent to report').toBeTruthy()

    // 1. The agent reports, with nobody looking at it.
    await page.evaluate((id) => window.cove.conductorSend(id, 'show me the fix'), target.chatId)
    await expect
      .poll(
        async () =>
          (await page.evaluate(
            async ([w, id]) =>
              (await window.cove.conductorGet(w))?.sessions.find((x) => x.chatId === id)?.latest,
            [ws!, target.chatId] as const
          )) ?? '',
        { timeout: 60_000 }
      )
      .toContain('rectangle is fixed')
    const shownDir = join(data, 'attachments', 'shown')
    await expect
      .poll(
        () =>
          existsSync(shownDir) ? readdirSync(shownDir).filter((n) => n.endsWith('.jpg')).length : 0,
        {
          timeout: 10_000
        }
      )
      .toBeGreaterThanOrEqual(2)
    const before = await asked()
    expect(
      before.filter((p) => p.includes('wt-repro')),
      'the window never drew the reply'
    ).toEqual([])

    // 2. The agent's cleanup removes its .superagent folder.
    rmSync(join(project, '.worktrees', 'wt-repro', '.superagent'), { recursive: true })
    expect(existsSync(light)).toBe(false)

    // 3. The person opens the agent later: both pictures are there, the never-made one says so.
    const row = page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
    await row.scrollIntoViewIfNeeded()
    await row.click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    const card = page
      .locator(`[data-testid="conductor-session"][data-chat="${target.chatId}"] .cr-open`)
      .first()
    await card.scrollIntoViewIfNeeded()
    await card.click()
    const chat = page.getByTestId('agent-docked-chat')
    await expect(chat).toBeVisible({ timeout: 20_000 })
    const thumbs = chat.locator('.md-img-thumb img[alt^="After, "]')
    await expect(thumbs).toHaveCount(2, { timeout: 20_000 })
    for (const i of [0, 1])
      await expect
        .poll(() => thumbs.nth(i).evaluate((im) => (im as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(100)
    const missing = chat.locator('.md-img-missing').filter({ hasText: 'Before' })
    await expect(missing).toHaveCount(1)
    await expect(missing).toContainText('Before')
    await expect(missing).toContainText('Picture no longer on disk')
    await expect(chat.getByText('zoom-stopped-after')).toHaveCount(0)
    const after = await asked()
    expect(after.some((p) => p === light)).toBe(true)
    await thumbs.first().scrollIntoViewIfNeeded()
    await shots(page, 'reply-pictures-after-cleanup')

    // 4. A fresh window (the cache in main cleared by nothing but the copy): still there.
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await row.click()
    await card.click()
    await expect(
      page.getByTestId('agent-docked-chat').locator('.md-img-thumb img[alt^="After, "]')
    ).toHaveCount(2, {
      timeout: 20_000
    })
  } finally {
    await app.close()
    rmSync(project, { recursive: true, force: true })
  }
})
