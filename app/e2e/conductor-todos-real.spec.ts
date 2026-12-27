import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  chmodSync,
  rmSync,
  existsSync,
  readFileSync,
  copyFileSync
} from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Estimated progress on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding copies
 * of cove.db and transcripts.sqlite): the real agents' own task lists and tool histories give their
 * numbers. One agent is set running by a stand-in `claude` that writes a real TodoWrite (2 of 4
 * done, one in progress → 63%) and then never finishes; another waits on a permission. Opt-in;
 * TODOS_SHOTS=<folder> saves the pictures (cards, opened agent, fleet ring; light and dark).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.TODOS_SHOTS
const PROJECT = process.env.PROGRESS_PROJECT ?? 'superagent'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-t', model: 'claude-opus-5-5', tools: [] })
let n = 0
process.stdin.on('data', () => {
  n++
  const total = Number(process.env.TODOS_TOTAL || 7), nd = Number(process.env.TODOS_DONE || 3)
  const items = Array.from({ length: total }, (_, i) => ({ text: ['Read the card code', 'Add the agent_todos tool', 'Feed the progress estimate', 'Draw the chip and list', 'Test on a real-data copy', 'Light and dark pictures', 'Push to main'][i % 7], status: i < nd ? 'done' : i === nd ? 'doing' : 'pending' }))
  out({ type: 'assistant', session_id: 's-t', message: { id: 'm' + n, role: 'assistant', model: 'claude-opus-5-5',
    content: [{ type: 'tool_use', id: 'tu' + n, name: 'mcp__cove-browser__agent_todos', input: { items } }] } })
  out({ type: 'user', session_id: 's-t', message: { role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'tu' + n, content: 'Recorded.' }] } })
})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and TODOS_SHOTS')

test('real data: a worker that calls agent_todos shows "3/7" on its card and the list in the opened agent', async () => {
  test.setTimeout(240_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-todos-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const info = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      let best: { ws: string; name: string; live: string[]; n: number } | null = null
      for (const w of tree.flatMap((g) => g.workspaces)) {
        const st = await window.cove.conductorGet(w.id)
        const live = (st?.sessions ?? []).filter((s) => s.status !== 'closed')
        if (live.length && (!best || live.length > best.n))
          best = {
            ws: w.id,
            name: w.name,
            n: live.length,
            live: live.filter((s) => s.status === 'idle').map((s) => s.chatId)
          }
      }
      return best!
    })
    console.log('TODOS project', info.name, 'live agents', info.n)
    const running = info.live[0]
    await page.evaluate(([id]) => void window.cove.conductorSend(id, 'Keep going.'), [running])
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ has: page.locator('.sidebar-conductor-name', { hasText: info.name }) })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const card = panel.locator(`.cr[data-chat="${running}"]`)
    await page.waitForTimeout(6000)
    console.log('TODOS state', JSON.stringify(await page.evaluate(async (a) => { const st = await window.cove.conductorGet(a.ws); const s = st!.sessions.find((x) => x.chatId === a.id); return { status: s?.status, progress: s?.progress } }, { ws: info.ws, id: running })))
    console.log('TODOS card', (await card.innerText()).replace(/\n/g, ' | '))
    const T = Number(process.env.TODOS_TOTAL || 7), D = Number(process.env.TODOS_DONE || 3)
    await expect(card.getByTestId('card-todos')).toContainText(`${D}/${T}`, { timeout: 15_000 })
    await expect(card.getByTestId('agent-progress')).toBeVisible()
    mkdirSync(OUT!, { recursive: true })
    // TODOS_DUMP=<file>: the project's agents as the phone gets them, for the iOS harness (CONDUCTOR_STATES).
    if (process.env.TODOS_DUMP) {
      const sessions = (await page.evaluate((ws) => window.cove.conductorGet(ws), info.ws))!.sessions
      writeFileSync(process.env.TODOS_DUMP, JSON.stringify({ 'w-site': sessions }))
    }
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT!, `todos-${name}-${dark ? 'dark' : 'light'}.png`) })
        if (name === 'cards') {
          await card.scrollIntoViewIfNeeded()
          await card.screenshot({ path: join(OUT!, `card-only-${dark ? 'dark' : 'light'}.png`) }).catch(() => {})
        }
      }
      await theme(false)
    }
    await shoot('cards')
    await card.hover()
    await card.getByLabel('Show details').click()
    await expect(card.getByTestId('card-todos-list').locator('li')).toHaveCount(T)
    await card.scrollIntoViewIfNeeded()
    await page.mouse.move(5, 5)
    await shoot('card-expanded')
    await card.getByLabel('Hide details').click({ force: true })
    // The card re-renders under the running stand-in, so a locator click lands on a detached button:
    // click the live one in the page.
    await page.evaluate((id) => (document.querySelector(`.cr[data-chat="${id}"] .cr-open`) as HTMLElement).click(), running)
    const insp = page.locator(`[data-testid=conductor-inspector][data-chat="${running}"]`)
    await expect(insp).toBeVisible()
    await page.waitForTimeout(1200)
    await expect(insp.getByTestId('open-todos')).toContainText(`${D} of ${T} done`)
    await shoot('open')
    // The list shows once: the chat's Tasks panel when it has it, else unfolded from the header.
    const panelN = await page.locator('.easy-tasks-count').count()
    console.log('TODOS tasks panel', panelN)
    if (panelN) await expect(insp.getByTestId('open-todos-list')).toHaveCount(0)
    else {
      await insp.getByTestId('open-todos').locator('button').click()
      await expect(insp.getByTestId('open-todos-list').locator('li')).toHaveCount(T)
      await shoot('open-list')
    }
    // With the list in the chat (as a live agent_todos puts it, which the stand-in's whole-message
    // output does not), the Tasks panel has it and the header keeps only its one line.
    await page.evaluate(
      ([id, t, d]) => {
        const st = (window as unknown as { __store: { getState(): { setTodos(c: string, l: unknown[]): void } } }).__store
        const names = ['Read the card code', 'Add the agent_todos tool', 'Feed the progress estimate', 'Draw the chip and list', 'Test on a real-data copy', 'Light and dark pictures', 'Push to main']
        st.getState().setTodos(id as string, Array.from({ length: t as number }, (_, i) => ({ content: names[i % 7], status: i < (d as number) ? 'completed' : i === d ? 'in_progress' : 'pending' })))
      },
      [running, T, D] as const
    )
    await expect(page.locator('.easy-tasks-count')).toContainText(`${D}/${T}`, { timeout: 30_000 })
    await expect(insp.getByTestId('open-todos-list')).toHaveCount(0)
    await expect(insp.getByTestId('open-todos').locator('button')).toHaveCount(0)
    await page.waitForTimeout(800)
    await shoot('open-panel')
    console.log('TODOS open panel', await page.locator('.easy-tasks-count').allInnerTexts())
  } finally {
    await app.close()
    rmSync(tmp, { recursive: true, force: true })
  }
})
