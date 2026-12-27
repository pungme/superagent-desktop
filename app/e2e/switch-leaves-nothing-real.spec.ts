import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { spawn, execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * After a switch nothing of the chat you left is in the page at any opacity, also when frames are
 * late: every animation is frozen at its first frame here (playback rate 0) and LEFT_LOAD (40) busy
 * processes run beside it. Conductor → Conductor fast and slow, an agent opened and closed, asleep and
 * back. On a clone of a real store: COVE_PERF_DATA=<data_copy folder>; LEFT_SHOTS=<folder> for
 * pictures in light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.LEFT_SHOTS
test.skip(!DATA, 'set COVE_PERF_DATA')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

/** What is drawn (display, visibility; opacity does not excuse it) of any project or chat but these. */
const leftOver = (page: Page, ws: string): Promise<string[]> =>
  page.evaluate((id) => {
    const drawn = (e: Element): boolean =>
      e.checkVisibility({ visibilityProperty: true }) && e.getClientRects().length > 0
    const out: string[] = []
    for (const e of document.querySelectorAll('.workspace-host[data-ws]'))
      if (e.getAttribute('data-ws') !== id && drawn(e))
        out.push(`project ${e.getAttribute('data-ws')}`)
    const desks = [...document.querySelectorAll('.workspace-view[data-desk]')].filter(drawn)
    for (const e of desks)
      if (!e.closest(`.workspace-host[data-ws="${id}"]`))
        out.push(`chat ${e.getAttribute('data-desk')}`)
    // The agents list on its own too, wherever in the page it is drawn.
    for (const e of document.querySelectorAll('[data-testid=conductor-panel], .cd-tree .cr'))
      if (!e.closest(`.workspace-host[data-ws="${id}"]`) && drawn(e)) out.push('an agents list')
    // One Main, and at most the opened agent docked beside it.
    if (desks.filter((e) => !e.classList.contains('docked')).length > 1)
      out.push('two chats at once')
    for (const e of document.querySelectorAll('.cd-out'))
      if (drawn(e)) out.push('the view that left')
    return out
  }, ws)

test('nothing of the chat you left stays in the page, with animations stalled', async () => {
  test.setTimeout(180_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-left-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('chmod', ['-R', 'u+w', data])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const app = await electron.launch({
    args: [
      '--force-device-scale-factor=2',
      join(__dirname, '..', 'out', 'main', 'index.js'),
      '--use-mock-keychain',
      '--password-store=basic'
    ],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_FAKE_WORKING: '1',
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    }
  })
  const load = Array.from({ length: Number(process.env.LEFT_LOAD ?? 40) }, () =>
    spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(), 150000); for(;;);'], {
      stdio: 'ignore'
    })
  )
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0') // the copy may have it folded
    })
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.setSize(1440, 900)
      w.webContents.setBackgroundThrottling(false)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    const ids = await page.evaluate(async () =>
      [...(await window.cove.conductorOverview())]
        .sort((a, b) => b.total - a.total)
        .slice(0, 3)
        .map((o) => o.workspaceId)
    )
    expect(ids.length).toBe(3)
    const go = (ws: string): Promise<void> =>
      page
        .locator(`[data-testid=sidebar-conductor-row][data-ws="${ws}"] .sidebar-conductor-name`)
        .click({ force: true })
    const panel = (ws: string): string =>
      `.workspace-host[data-ws="${ws}"] [data-testid=conductor-panel]`
    for (const ws of ids) {
      await go(ws)
      await expect(page.locator(`${panel(ws)} .cr:visible`).first()).toBeVisible({
        timeout: 60_000
      })
    }
    // The check sees a chat left in the page, even at 1 %.
    const other = page.locator(`.workspace-host[data-ws="${ids[0]}"]`)
    await other.evaluate((e: HTMLElement) => (e.style.cssText += 'display:flex;opacity:0.01'))
    expect(await leftOver(page, ids[2])).toEqual(
      expect.arrayContaining([`project ${ids[0]}`, 'an agents list'])
    )
    await other.evaluate((e: HTMLElement) => {
      e.style.display = 'none'
      e.style.opacity = ''
    })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Animation.enable')
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 })

    for (const ws of [...ids, ...ids]) {
      await go(ws)
      await expect(page.locator(panel(ws))).toBeVisible()
      expect(await leftOver(page, ws), 'right after a switch').toEqual([])
    }
    // Fast: a click every 60 ms, whatever the window has managed to draw.
    for (let i = 0; i < 9; i++) {
      await go(ids[i % 3])
      await page.waitForTimeout(60)
    }
    await expect(page.locator(panel(ids[2]))).toBeVisible()
    expect(await leftOver(page, ids[2]), 'after fast switching').toEqual([])
    // An agent opened and closed: its slide is stalled, and the view that left goes all the same.
    for (let i = 0; i < 2; i++) {
      await page
        .locator(`${panel(ids[2])} .cr-open:visible`)
        .nth(i)
        .click({ force: true })
      await expect.poll(() => leftOver(page, ids[2]), { timeout: 3000 }).toEqual([])
      await page
        .getByTestId('conductor-inspector-back')
        .locator('visible=true')
        .first()
        .click({ force: true })
      await expect.poll(() => leftOver(page, ids[2]), { timeout: 3000 }).toEqual([])
    }
    // Asleep and back, with a switch in between.
    const sight = (on: boolean): Promise<void> =>
      app.evaluate(({ BrowserWindow }, v) => {
        const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
        w.webContents.send('app:window-visible', v)
        w.webContents.send('app:focus', v)
      }, on)
    await sight(false)
    await go(ids[0])
    await sight(true)
    await expect(page.locator(panel(ids[0]))).toBeVisible()
    expect(await leftOver(page, ids[0]), 'after sleep and wake').toEqual([])

    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await go(ids[1])
        await go(ids[0])
        await page.waitForTimeout(600)
        await page.screenshot({ path: join(SHOTS, `after-switch-${theme}.png`) })
      }
    }
  } finally {
    load.forEach((p) => p.kill('SIGKILL'))
    await app.close()
  }
})
