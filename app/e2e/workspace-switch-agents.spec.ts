import { test, expect, _electron as electron } from '@playwright/test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Switching workspaces never stops an agent of the workspace you leave (2026-12-15, "switch
 * workspace cause the other agent in another workspace to stop", "sometimes it stopped responding
 * when switch between the workspace"). The window's project and chat lists hold only the workspace
 * on screen, so a switch used to unmount every chat view of the other one, and an unmounting chat
 * view stops its agent; switching back rebuilt them all.
 *
 * A stand-in `claude` streams a reply for ~7 s. Mid-turn the spec makes a second workspace and
 * switches back and forth 11 times. The turn must finish (its last words and its end in the
 * transcript), the agent's process must never be killed or started again, the window must send no
 * `agent:stop`, the chat must be the same element as before, and the box must answer a key at once.
 * SHOTS=<dir> saves light and dark pictures mid-turn and after.
 */
const OUT = process.env.SHOTS

/** A stand-in `claude` that streams one reply for ~7 s and notes start / turn / done / killed in `log`. */
const standIn = (log: string): string =>
  `#!${process.execPath}
const fs = require('fs')
const note = (s) => fs.appendFileSync(${JSON.stringify(log)}, s + ' ' + process.pid + '\\n')
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('-p') && !process.argv.includes('--input-format')) { console.log('Title'); process.exit(0) }
note('start ' + JSON.stringify(process.argv.slice(2).filter((a) => a.startsWith('-')).join(',')))
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { note('killed:' + s); process.exit(0) })
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
let turns = 0
process.stdin.on('data', () => {
  if (turns++) return
  note('turn')
  out({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } })
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } })
  let i = 0
  let text = ''
  const t = setInterval(() => {
    const w = 'word' + i + ' '
    text += w
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } } })
    if (++i < 24) return
    clearInterval(t)
    text += 'FINISHED-AFTER-SWITCHING'
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'FINISHED-AFTER-SWITCHING' } } })
    out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })
    out({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text }] } })
    out({ type: 'result', subtype: 'success', usage: {}, duration_api_ms: 7000 })
    note('done')
  }, 300)
})
setInterval(() => {}, 1000)
`
/** COVE_APP_OUT=<an older build's out folder> runs the same steps on it (the before). */
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test('switching workspaces mid-turn keeps the other workspace’s agent running', async () => {
  test.setTimeout(120_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-wsagents-'))
  const data = join(tmp, 'data')
  const proj = join(tmp, 'e2e-project')
  mkdirSync(data)
  mkdirSync(proj)
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  const log = join(tmp, 'agent.log')
  const bin = join(tmp, 'claude')
  writeFileSync(bin, standIn(log))
  chmodSync(bin, 0o755)
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_CLAUDE_BIN: bin,
      NODE_ENV: 'production'
    }
  })
  const lines = (): string[] =>
    existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    // Every agent:stop the window sends main.
    await app.evaluate(({ BrowserWindow }) => {
      const g = globalThis as unknown as { stops: string[] }
      g.stops = []
      BrowserWindow.getAllWindows()[0].webContents.on('ipc-message', (_e, ch, _id, why) => {
        if (ch === 'agent:stop') g.stops.push(String(why))
      })
    })
    const chatId = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      // Filed in Default, as every project of the person's is (one with none shows in all).
      await window.cove.spacesAssign(ws.id, (await window.cove.spacesList()).active)
      return window.cove.chatCreate(ws.id)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    await page.click('.sidebar-item:has-text("e2e-project")')
    const desk = page.locator(`[data-desk="${chatId}"]`)
    const input = desk.locator('textarea.easy-input')
    await expect(input).toBeVisible({ timeout: 15_000 })
    await input.fill('take your time')
    await input.press('Enter')
    await expect(desk).toContainText('word2', { timeout: 20_000 })
    await desk.evaluate((el) => el.setAttribute('data-switch-mark', '1'))
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(150)
        await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    await shoot('1-streaming')

    // A second workspace, made and switched to from the real menu, then back and forth.
    const switcher = page.locator('[data-testid=workspace-switcher]')
    await switcher.click()
    await page.getByText('+ New workspace…').click()
    await page.getByPlaceholder('Name, e.g. WePush').fill('Hobby')
    await page.keyboard.press('Enter')
    await expect(switcher).toHaveText(/Hobby/)
    // The project is out of this workspace's project list (the sidebar's Recents may still name it).
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await window.cove.storeTree()).flatMap((g) => g.workspaces.map((w) => w.name))
        )
      )
      .not.toContain('e2e-project')
    await shoot('2-other-workspace')
    let here = 'Hobby'
    for (let i = 0; i < 11; i++) {
      const to = here === 'Hobby' ? 'Default' : 'Hobby'
      await switcher.click()
      await page.getByRole('menuitemradio', { name: to }).click()
      await expect(switcher).toHaveText(new RegExp(to))
      here = to
    }
    expect(here).toBe('Default')
    // Every fact first (so a failing build reports them all), then the checks.
    const sameChat =
      (await page.locator(`[data-desk="${chatId}"][data-switch-mark="1"]`).count()) === 1
    const finished = await expect(desk)
      .toContainText('FINISHED-AFTER-SWITCHING', { timeout: 30_000 })
      .then(
        () => true,
        () => false
      )
    await page.waitForTimeout(500)
    const stops = await app.evaluate(() => (globalThis as unknown as { stops: string[] }).stops)
    const saved = await page.evaluate((id) => window.cove.chatLoad(id), chatId)
    const facts = {
      sameChat,
      finished,
      savedFinished: saved.includes('FINISHED-AFTER-SWITCHING'),
      stops,
      agentLog: lines()
    }
    console.log('WS-AGENTS', JSON.stringify(facts))
    await shoot('3-finished')
    expect(stops, 'agent:stop sent by switching').toEqual([])
    expect(
      lines().filter((l) => l.startsWith('killed')),
      'agent process killed'
    ).toEqual([])
    expect(
      lines().filter((l) => l.startsWith('start') && l.includes('--mcp-config')).length,
      'agent started again'
    ).toBe(1)
    expect(sameChat, 'the chat was remounted').toBe(true)
    expect(finished && facts.savedFinished, 'the turn finished').toBe(true)
    const agentPid = lines()
      .find((l) => l.startsWith('start') && l.includes('--mcp-config'))!
      .split(' ')
      .pop()
    expect(lines().filter((l) => l === `done ${agentPid}`).length, 'the turn ended').toBe(1)

    // The box answers a key at once.
    await input.click()
    const t0 = Date.now()
    await page.keyboard.type('x')
    await expect(input).toHaveValue('x', { timeout: 2000 })
    expect(Date.now() - t0).toBeLessThan(500)
  } finally {
    await app.close()
    rmSync(tmp, { recursive: true, force: true })
  }
})

/**
 * The guard under every UI change: a chat view that goes away mid-turn (here its project's chat
 * list is emptied, so WorkspaceView unmounts it) hands the agent to main instead of stopping it.
 * The turn runs on and is saved; the view that comes back adopts the same process and shows the end.
 */
test('a chat view unmounted mid-turn never stops its agent', async () => {
  test.setTimeout(120_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-release-'))
  const data = join(tmp, 'data')
  const proj = join(tmp, 'e2e-project')
  mkdirSync(data)
  mkdirSync(proj)
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  const log = join(tmp, 'agent.log')
  const bin = join(tmp, 'claude')
  writeFileSync(bin, standIn(log))
  chmodSync(bin, 0o755)
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_CLAUDE_BIN: bin,
      NODE_ENV: 'production'
    }
  })
  const lines = (): string[] =>
    existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    const { chatId, wsId } = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      return { chatId: await window.cove.chatCreate(ws.id), wsId: ws.id }
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    await page.click('.sidebar-item:has-text("e2e-project")')
    const desk = page.locator(`[data-desk="${chatId}"]`)
    const input = desk.locator('textarea.easy-input')
    await expect(input).toBeVisible({ timeout: 15_000 })
    await input.fill('take your time')
    await input.press('Enter')
    await expect(desk).toContainText('word2', { timeout: 20_000 })
    // Unmount the view mid-turn: the window's project list loses the project for a moment.
    await desk.evaluate((el) => el.setAttribute('data-switch-mark', '1'))
    await page.evaluate(() => {
      const st = (window as unknown as { __store: { setState: (p: object) => void } }).__store
      st.setState({ tree: [], parked: [] })
    })
    await expect(desk).toHaveCount(0)
    await page.waitForTimeout(1500)
    expect(
      lines().filter((l) => l.startsWith('killed')),
      'killed when its view went away'
    ).toEqual([])
    // The view comes back and shows the turn's end, from the same process.
    await page.evaluate(() =>
      (
        window as unknown as { __store: { getState: () => { refresh: () => Promise<void> } } }
      ).__store
        .getState()
        .refresh()
    )
    await expect(desk).toContainText('FINISHED-AFTER-SWITCHING', { timeout: 30_000 })
    const saved = await page.evaluate((id) => window.cove.chatLoad(id), chatId)
    expect(saved).toContain('FINISHED-AFTER-SWITCHING')
    // The agent was never killed before its turn ended (main stops a released agent after it).
    const all = lines()
    console.log('WS-RELEASE', JSON.stringify(all))
    const pid = all
      .find((l) => l.startsWith('start') && l.includes('--mcp-config'))!
      .split(' ')
      .pop()
    const doneAt = all.indexOf(`done ${pid}`)
    expect(doneAt, 'the turn ended').toBeGreaterThan(-1)
    expect(
      all.findIndex((l) => l.startsWith('killed') && l.endsWith(` ${pid}`)) < 0 ||
        all.findIndex((l) => l.startsWith('killed') && l.endsWith(` ${pid}`)) > doneAt,
      'killed mid-turn'
    ).toBe(true)
  } finally {
    await app.close()
    rmSync(tmp, { recursive: true, force: true })
  }
})
